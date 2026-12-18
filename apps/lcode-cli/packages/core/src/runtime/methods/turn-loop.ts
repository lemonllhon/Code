import { beginLocalTurnPreparation, READ_SESSION_CONTEXT_TOOL_NAME } from "@lcode/contracts";
import {
  CompactPhase,
  CompactReason,
  CoreErrorType,
  createCoreError,
  createMessageId,
  traceContextToLogContext,
} from "../deps.js";
import {
  buildRuntimeModeReminderBody,
  buildPlanModeExitReminderBody,
  buildRuntimeOutputStyleReminderBody,
  buildTodoReminderBody,
  createCompactRapidRefillError,
  throwIfTurnAborted,
  shouldBuildTodoReminder,
} from "../helpers/index.js";
import {
  systemReminderAttachmentEntry,
  todoReminderRuntimeMetadata,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { runSessionMemoryCommand } from "./session-memory-command.js";
import { runModelBackedTurnStep } from "./turn-model-step.js";
import {
  evaluateRapidRefill,
  MAX_CONSECUTIVE_RAPID_REFILLS,
  RAPID_REFILL_TOOL_TURN_THRESHOLD,
  recordCompactHistoryRound,
  recordCompactSuccess,
  withTurnRecallOverlaysDetached,
} from "./turn-loop-state.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  appendTurnRequestEntries,
  assertTurnRequestBranch,
  commitTurnRequestEntries,
  isTurnContinuationRecoveryActive,
} from "./turn-output-token-continuation.js";
import { activateExecutionFailoverAtSafeBoundary } from "./model-failover-router.js";
import { clearGitContextForModelStep } from "./turn-git-context.js";
import {
  commitPreparedProjectMemoryRecall,
  prepareProjectMemoryRecallForTurn,
  type PreparedProjectMemoryRecall,
} from "./turn-project-memory-recall.js";
import {
  commitPreparedSessionHistoryRecall,
  prepareSessionHistoryRecallForTurn,
  type PreparedSessionHistoryRecall,
} from "./turn-session-history-recall.js";
import { runTimedTurnPreparation } from "./turn-preparation-timing.js";
import { prepareMaxTurnsWrapUpForModelStep } from "./turn-budget-wrapup.js";
import { projectTurnRequestTools } from "./turn-capability-exposure.js";
import { observeModelRequestStarted } from "./turn-context-statistics.js";
import {
  beginTurnModelRequest,
  refreshLiveRoleRoster,
  refreshRunningPromptInstruction,
} from "./turn-request-projection.js";
import { ensureNativeContextCompatible } from "./compact-native-context.js";
import { activateBackgroundCompact } from "./compact-background.js";
import { MCP_OPTIONAL_FOREGROUND_WAIT_MS } from "./mcp.js";
import { restoreArchiveOriginalsForTurn } from "./microcompact-store.js";
export { beginTurnModelRequest } from "./turn-request-projection.js";
export { appendProjectMemoryRecallForTurn } from "./turn-project-memory-recall.js";

export async function runRegularTurnLoop(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  this.backgroundCompact?.cancelPending();
  if (state.memoryFocus !== undefined)
    return runSessionMemoryCommand(this, state, state.memoryFocus, () =>
      runModelLoop.call(this, state),
    );
  return runModelLoop.call(this, state);
}

async function runModelLoop(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  let observeFirstPreparation = true;
  while (true) {
    throwIfTurnAborted(state.turnAbortSignal);
    // 这是跨供应商交接的唯一健康路径：上一 model-step（含完整工具批次）已结束，
    // 下一请求尚未组装。UI command 本身绝不改正在使用的 model。
    const failoverActivation = await activateExecutionFailoverAtSafeBoundary(this, state);
    if (failoverActivation === "blocked") {
      const target = this.executionFailoverPolicyPort.resolve(
        this.executionFailoverScope ?? {
          foregroundExecutionId: this.activeForegroundExecution?.foregroundExecutionId,
        },
      );
      // 已投影 blocked 后不能继续拿旧 A 请求；否则 UI 显示切换失败，实际执行却静默回退。
      throw createCoreError(
        CoreErrorType.ModelError,
        "Requested model switch could not be activated",
        {
          context: {
            code: "execution_failover_target_blocked",
            ...(target
              ? {
                  modelId: target.modelSelection.modelId,
                  providerId: target.modelSelection.providerId,
                }
              : {}),
          },
          recoverable: true,
        },
      );
    }
    throwIfTurnAborted(state.turnAbortSignal);
    const outputTokenRecoveryActive = isTurnContinuationRecoveryActive(state.turnRequestState);
    // guide 只允许由完整 tool result batch 设置这个一次性诊断；普通 queue 不在
    // model roundtrip 起点消费，避免把未来 turn 错并入当前 product turn。
    const drainedSteerForNextRequest = state.drainedSteerForNextRequest;
    state.drainedSteerForNextRequest = undefined;

    if (state.modelStepCount > 0 && !outputTokenRecoveryActive) {
      const drainedRuntimeCommands = await this.drainPendingRuntimeCommandsForActiveLoop();
      state.backgroundSubagentResultConsumed ||=
        drainedRuntimeCommands.backgroundSubagentResultConsumed;
      state.workflowResultConsumed ||= drainedRuntimeCommands.workflowResultConsumed;
      appendTurnRequestEntries(state.turnRequestState, drainedRuntimeCommands.runtimeEntries);
      if (drainedRuntimeCommands.drained > 0) {
        state.repeatedToolCallSignature = undefined;
        state.repeatedToolCallStreakCount = 0;
      }
    }

    // 账号事实由显式 Git 查询与执行时认证取得，普通模型步骤不能等待可选 Git provider。
    clearGitContextForModelStep(state);
    // 仅首次慢准备补一条分段摘要，避免误判为 MCP 建连。
    const observePreparation = observeFirstPreparation;
    observeFirstPreparation = false;
    let preparedMemoryRecall: PreparedProjectMemoryRecall = {};
    let preparedSessionRecall: PreparedSessionHistoryRecall = {};
    await runTimedTurnPreparation({
      traceContext: state.turnTraceContext,
      signal: state.turnAbortSignal,
      ensureActive: () => throwIfTurnAborted(state.turnAbortSignal),
      steps: [
        // mcp（可选软限时）、project_memory（磁盘只读）与 session_history（SQLite 只读）相互独立，并发准备后再按固定顺序提交。
        {
          parallel: [
            [
              "mcp",
              () =>
                this.initializeMcp(state.turnTraceContext, {
                  softDeadlineMs: MCP_OPTIONAL_FOREGROUND_WAIT_MS,
                  signal: state.turnAbortSignal,
                }),
            ],
            [
              "project_memory",
              async () => {
                preparedMemoryRecall = await prepareProjectMemoryRecallForTurn(this, state);
              },
            ],
            [
              "session_history",
              async () => {
                preparedSessionRecall = await prepareSessionHistoryRecallForTurn(this, state);
              },
            ],
          ],
        },
        [
          "compaction",
          // Images 请求只用本轮正文；压缩历史会误用只支持生图的模型。
          async () => {
            if (state.imageGeneration?.model !== state.model) {
              await compactTurnRequestBeforeModelStep(this, state);
            }
          },
        ],
      ],
      ...(observePreparation
        ? {
            onSlow: (summary) =>
              this.logger?.info("Turn preparation was slow", {
                ...traceContextToLogContext(state.turnTraceContext),
                ...summary,
                event: "turn.preparation.slow",
                module: "core.runtime",
              }),
          }
        : {}),
    });
    commitPreparedProjectMemoryRecall(state, preparedMemoryRecall);
    commitPreparedSessionHistoryRecall(state, preparedSessionRecall);
    prepareMaxTurnsWrapUpForModelStep(this, state, outputTokenRecoveryActive);
    const finishTools = beginLocalTurnPreparation(state.turnTraceContext, "tools");
    // automation 派发到已 active 会话或重试恢复时，入口 metadata 可能没有带到
    // loop state；但 queryId 仍是 automation-*。provider 请求边界必须按 queryId 再硬过滤
    // 创建/修改工具；删除自身的权限由 handler 根据本轮可信身份校验。
    const tools = projectTurnRequestTools(this, state);
    finishTools();
    if (!outputTokenRecoveryActive && this.needsPlanModeExitReminder) {
      this.needsPlanModeExitReminder = false;
      commitTurnRequestEntries(this, state.turnRequestState, [
        systemReminderAttachmentEntry("plan_mode_exit", buildPlanModeExitReminderBody()),
      ]);
    }
    const isChildRuntime =
      this.config.taskType === "subagent_child" ||
      this.config.taskType === "workflow_child" ||
      this.config.taskType === "nested_workflow_child";
    const runtimeModeReminderBody = outputTokenRecoveryActive
      ? null
      : buildRuntimeModeReminderBody(
          state.turnRequestState.entries,
          this.getMode(),
          this.getPlanEnabled(),
          isChildRuntime,
        );
    if (runtimeModeReminderBody) {
      commitTurnRequestEntries(this, state.turnRequestState, [
        systemReminderAttachmentEntry("runtime_mode", runtimeModeReminderBody),
      ]);
    }
    if (
      !outputTokenRecoveryActive &&
      tools.some((tool) => tool.name === "TodoWrite") &&
      shouldBuildTodoReminder(state.turnRequestState.entries)
    ) {
      const currentTodos = await this.readSessionTodosForContext(state.turnTraceContext);
      const reminderBody = buildTodoReminderBody(currentTodos);
      commitTurnRequestEntries(this, state.turnRequestState, [
        systemReminderAttachmentEntry("todo_reminder", reminderBody),
      ]);
      await this.persistSyntheticUserNoticeForSession({
        messageID: createMessageId(),
        metadata: { runtimeMessage: todoReminderRuntimeMetadata() },
        sessionId: this.sessionId,
        source: "todo_reminder",
        text: reminderBody,
        traceContext: state.turnTraceContext,
      });
    }
    const outputStyleReminderBody =
      state.modelStepCount === 0
        ? buildRuntimeOutputStyleReminderBody(state.turnOutputStyle)
        : null;
    if (outputStyleReminderBody) {
      // output_style 是 provider-visible 的当前 turn runtime attachment，
      // 需要进入内存历史参与后续 request 的增量轨迹；但不把它落 session。
      commitTurnRequestEntries(this, state.turnRequestState, [
        systemReminderAttachmentEntry("output_style", outputStyleReminderBody),
      ]);
    }
    await refreshRunningPromptInstruction(this, state);
    await refreshLiveRoleRoster(this, state);
    throwIfTurnAborted(state.turnAbortSignal);
    const archiveReadAvailable = canReadArchivedResults(state, tools);
    const {
      latestRealUserMessageIndex,
      messages,
      recordedMessages,
      requestEntries,
      promptInstruction,
      directoryRules,
      sourceEntries,
      archiveUsageSignature,
    } = beginTurnModelRequest(this, state, archiveReadAvailable);

    // 生产包需要知道 Turn 是否已经跨过 provider 边界；这里只记录请求元数据，
    // 不记录 prompt、消息内容或 streaming chunk，避免泄露内容并控制日志量。
    observeModelRequestStarted(this, state, messages.length, requestEntries, tools);

    const result = await runModelBackedTurnStep.call(this, state, {
      archiveReadAvailable,
      drainedSteerForNextRequest,
      latestRealUserMessageIndex,
      messages,
      sourceEntries,
      archiveUsageSignature,
      // 被动压缩也从工作集恢复，避免将只对物理请求生效的提示写回历史。
      requestEntries: state.turnRequestState.entries,
      recordedMessages,
      promptInstruction,
      directoryRules,
      tools,
    });

    if (result === "break") {
      break;
    }
  }
}

export async function compactTurnRequestBeforeModelStep(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  const compactPhase = state.modelStepCount === 0 ? CompactPhase.PreRequest : CompactPhase.MidTurn;
  await withTurnRecallOverlaysDetached(state.turnRequestState, async () => {
    assertTurnRequestBranch(runtime, state.turnRequestState);
    const portable = await ensureNativeContextCompatible(
      runtime,
      state.model,
      state.turnTraceContext,
      state.turnRequestState.entries,
    );
    if (portable) state.turnRequestState.entries = portable;
    const requestTools = projectTurnRequestTools(runtime, state);
    const archiveReadAvailable = canReadArchivedResults(state, requestTools);
    if (!archiveReadAvailable) {
      await restoreArchiveOriginalsForTurn(
        runtime,
        state.turnRequestState,
        state.turnTraceContext,
        state.turnAbortSignal,
      );
    }
    // 单步只评估一次 stepRapidRefill，且仅硬容量压力压缩写入 compactTracking，防止同步双计数与软预算污染。
    const stepRapidRefill = evaluateRapidRefill(state.compactTracking);
    const sharedCompactContext = {
      archiveReadAvailable,
      compactReason: CompactReason.ContextLimit,
      maxRetainedHistoricalMedia: state.maxRetainedHistoricalMedia,
      model: state.model,
      modelStepIndex: state.modelStepCount,
      phase: compactPhase,
      rapidRefill: stepRapidRefill,
      turnRequestState: state.turnRequestState,
    };
    if (
      await activateBackgroundCompact(
        runtime,
        sharedCompactContext,
        state.turnTraceContext,
        state.events,
        state.turnAbortSignal,
      )
    ) {
      recordCompactHistoryRound(state);
      // 新增输入可能很大；使用现成候选后仍需检查当前请求，不能把候选有效误作容量安全。
    }
    // 在途后台摘要已按当前前缀快照计算；跳过微压缩既保护热前缀缓存，也避免改写早期条目令候选失配。
    if (runtime.backgroundCompact?.state !== "pending") {
      await runtime.microcompactIfNeeded(
        state.turnTraceContext,
        state.events,
        state.turnAbortSignal,
        {
          archiveReadAvailable,
          model: state.model,
          modelStepIndex: state.modelStepCount,
          phase: compactPhase,
          turnRequestState: state.turnRequestState,
        },
      );
    }
    throwIfTurnAborted(state.turnAbortSignal);

    const autoCompactContext = {
      ...sharedCompactContext,
      requestTools,
      lastCompactWasCapacityPressure: undefined as boolean | undefined,
    };
    const autoCompactOutcome = await runtime.autoCompactIfNeeded(
      state.turnTraceContext,
      state.events,
      state.turnAbortSignal,
      autoCompactContext,
    );
    if (autoCompactOutcome === "rapid_refill_blocked") {
      throw createCompactRapidRefillError({
        consecutiveRapidRefills: stepRapidRefill.consecutiveRapidRefills,
        maxConsecutiveRapidRefills: MAX_CONSECUTIVE_RAPID_REFILLS,
        toolTurnThreshold: RAPID_REFILL_TOOL_TURN_THRESHOLD,
        toolTurnsSinceCompact: stepRapidRefill.toolTurnsSinceCompact,
      });
    }
    if (autoCompactOutcome === "compacted") {
      if (autoCompactContext.lastCompactWasCapacityPressure === true) {
        recordCompactSuccess(state, stepRapidRefill);
      }
      recordCompactHistoryRound(state);
    }
  });
}

function canReadArchivedResults(
  state: RegularTurnLoopState,
  tools: readonly { name: string }[],
): boolean {
  return (
    state.model.properties.supportsToolCall &&
    tools.some((tool) => tool.name === READ_SESSION_CONTEXT_TOOL_NAME)
  );
}
