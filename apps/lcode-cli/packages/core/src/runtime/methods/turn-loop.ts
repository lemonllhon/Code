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
} from "./turn-output-token-continuation.js";
import { activateExecutionFailoverAtSafeBoundary } from "./model-failover-router.js";
import { ProjectMemoryRecallIndex } from "../../memory/recall/index.js";
import { clearGitContextForModelStep } from "./turn-git-context.js";
import {
  freezeMemoryInjection,
  memoryEffectWorkspaceKey,
} from "../../memory/effect-observation.js";
import { appendSessionHistoryRecallForTurn } from "./turn-session-history-recall.js";
import { runTimedTurnPreparation } from "./turn-preparation-timing.js";
import { projectTurnRequestTools } from "./turn-capability-exposure.js";
import { observeModelRequestStarted } from "./turn-context-statistics.js";
import {
  beginTurnModelRequest,
  refreshRunningPromptInstruction,
} from "./turn-request-projection.js";
import { ensureNativeContextCompatible } from "./compact-native-context.js";
import { activateBackgroundCompact } from "./compact-background.js";
import { restoreArchiveOriginalsForTurn } from "./microcompact-store.js";
export { beginTurnModelRequest } from "./turn-request-projection.js";

export async function runRegularTurnLoop(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  this.backgroundCompact?.cancelPending();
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
    const outputTokenRecoveryActive = state.turnRequestState.outputTokenContinuationCount > 0;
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
    await runTimedTurnPreparation({
      traceContext: state.turnTraceContext,
      signal: state.turnAbortSignal,
      ensureActive: () => throwIfTurnAborted(state.turnAbortSignal),
      steps: [
        ["mcp", () => this.initializeMcp(state.turnTraceContext)],
        [
          "compaction",
          // Images 请求只用本轮正文；压缩历史会误用只支持生图的模型。
          async () => {
            if (state.imageGeneration?.model !== state.model) {
              await compactTurnRequestBeforeModelStep(this, state);
            }
          },
        ],
        ["project_memory", () => appendProjectMemoryRecallForTurn(this, state)],
        ["session_history", () => appendSessionHistoryRecallForTurn(this, state)],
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
    const runtimeModeReminderBody = outputTokenRecoveryActive
      ? null
      : buildRuntimeModeReminderBody(
          state.turnRequestState.entries,
          this.getMode(),
          this.getPlanEnabled(),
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
    const earlyRapidRefill = evaluateRapidRefill(state.compactTracking);
    if (
      await activateBackgroundCompact(
        runtime,
        {
          compactReason: CompactReason.ContextLimit,
          modelStepIndex: state.modelStepCount,
          phase: compactPhase,
          rapidRefill: earlyRapidRefill,
          archiveReadAvailable,
          model: state.model,
          turnRequestState: state.turnRequestState,
        },
        state.turnTraceContext,
        state.events,
        state.turnAbortSignal,
      )
    ) {
      recordCompactSuccess(state, earlyRapidRefill);
      recordCompactHistoryRound(state);
      // 新增输入可能很大；使用现成候选后仍需检查当前请求，不能把候选有效误作容量安全。
    }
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
    throwIfTurnAborted(state.turnAbortSignal);

    const rapidRefill = evaluateRapidRefill(state.compactTracking);
    const autoCompactOutcome = await runtime.autoCompactIfNeeded(
      state.turnTraceContext,
      state.events,
      state.turnAbortSignal,
      {
        compactReason: CompactReason.ContextLimit,
        modelStepIndex: state.modelStepCount,
        phase: compactPhase,
        rapidRefill,
        model: state.model,
        requestTools,
        archiveReadAvailable,
        turnRequestState: state.turnRequestState,
      },
    );
    if (autoCompactOutcome === "rapid_refill_blocked") {
      throw createCompactRapidRefillError({
        consecutiveRapidRefills: rapidRefill.consecutiveRapidRefills,
        maxConsecutiveRapidRefills: MAX_CONSECUTIVE_RAPID_REFILLS,
        toolTurnThreshold: RAPID_REFILL_TOOL_TURN_THRESHOLD,
        toolTurnsSinceCompact: rapidRefill.toolTurnsSinceCompact,
      });
    }
    if (autoCompactOutcome === "compacted") {
      recordCompactSuccess(state, rapidRefill);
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

export async function appendProjectMemoryRecallForTurn(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
): Promise<void> {
  if (
    state.memoryRecallAttempted ||
    state.modelStepCount !== 0 ||
    state.turnRequestState.outputTokenContinuationCount > 0
  ) {
    return;
  }

  // attempt 必须先于任何 I/O 落位；否则失败重试或 provider failover 会重复扫描与注入。
  state.memoryRecallAttempted = true;
  const query = state.turnRecallQuery?.trim();
  if (!query || !runtime.memoryRoot || !runtime.fileSystemPort) return;

  const startedAt = Date.now();
  runtime.projectMemoryRecallIndex ??= new ProjectMemoryRecallIndex();
  try {
    const outcome = await runtime.projectMemoryRecallIndex.recall({
      fileSystem: runtime.fileSystemPort,
      query,
      rootDir: runtime.memoryRoot,
      signal: state.turnAbortSignal,
      traceContext: state.turnTraceContext,
      ...(runtime.config?.memory?.rankingExperimentEnabled === true
        ? {
            rankingExperiment: {
              workspaceKey: memoryEffectWorkspaceKey(
                runtime.config.memory.workspaceIdentity,
                runtime.workspaceRoot,
              ),
              onUnavailable: () =>
                runtime.logger?.warn("Memory ranking experiment unavailable", {
                  event: "memory.ranking.unavailable",
                  module: "core.runtime",
                }),
            },
          }
        : {}),
    });
    if (outcome.attachment) {
      appendTurnRequestEntries(state.turnRequestState, [
        systemReminderAttachmentEntry("memory_recall", outcome.attachment),
      ]);
      if (runtime.config?.memory?.observationEnabled === true) {
        state.memoryEffectInjection = freezeMemoryInjection(outcome.results);
        state.memoryEffectScope = {
          rootDir: runtime.memoryRoot,
          workspaceKey: memoryEffectWorkspaceKey(
            runtime.config.memory.workspaceIdentity,
            runtime.workspaceRoot,
          ),
        };
      }
    }
    if ((outcome.scan?.failedDirectories ?? 0) > 0 || (outcome.health?.failedFileCount ?? 0) > 0) {
      // 部分扫描失败是显式健康事实，不应被当作完整的无匹配结果，也不能把原始路径写日志。
      runtime.logger?.warn("Project memory recall was incomplete", {
        ...traceContextToLogContext(state.turnTraceContext),
        event: "memory.recall.incomplete",
        failedDirectories: outcome.scan?.failedDirectories ?? 0,
        failedFileCount: outcome.health?.failedFileCount ?? 0,
        module: "core.runtime",
      });
    }
    runtime.logger?.debug("Project memory recall completed", {
      ...traceContextToLogContext(state.turnTraceContext),
      candidateCount: outcome.candidateCount,
      durationMs: Date.now() - startedAt,
      event: "memory.recall.completed",
      indexedCount: outcome.indexedCount,
      matchCount: outcome.matchCount,
      module: "core.runtime",
      outputCharacterCount: outcome.attachment?.length ?? 0,
    });
  } catch (error) {
    if (state.turnAbortSignal.aborted) return;
    // Recall 是可恢复的辅助上下文：扫描失败不能阻断用户主 turn，也不能回退注入整库正文。
    runtime.logger?.warn("Project memory recall failed", {
      ...traceContextToLogContext(state.turnTraceContext),
      durationMs: Date.now() - startedAt,
      errorName: error instanceof Error ? error.name : "UnknownError",
      event: "memory.recall.failed",
      module: "core.runtime",
    });
  }
}
