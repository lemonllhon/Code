import { recordBrowserTurnToolResult } from "../../repl/browser-turn-state.js";
import type {
  MessageId,
  ModelToolCall,
  ToolCall,
  ToolCallId,
  ToolExecutionResult,
  TraceContext,
} from "../deps.js";
import { createPartId, TurnMachineImpl } from "../deps.js";
import {
  createGitTurnShadowSession,
  emitStreamingToolLedgerUpdate,
  modelContentForToolResult,
  recordGitTurnDiffChanges,
  shouldCaptureGitTurnShadowForCalls,
  stringifyToolResultOutput,
  toRecordInput,
} from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelTextResult, StreamedToolExecutionResult } from "../types.js";
import { emitSyntheticStreamedToolError } from "./streaming-tool-synthetic-result.js";
import { mcpToolPartMetadata } from "./tool-part-metadata.js";
import {
  persistPendingToolParts,
  projectToolNameForNonEmptyBoundary,
  type PendingToolPartInput,
} from "./tool-part-persistence.js";
import { drainInlineGuideForNextRequest } from "./turn-guide-drain.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { isAutomationMutationRestrictedTurn, recordCompletedToolBatch } from "./turn-loop-state.js";
import { emitNestedModelUsageEvents } from "./turn-nested-model-usage.js";
import { persistToolModelStepFinish } from "./turn-step-finish.js";
import {
  persistModelStepToolResults,
  type ModelStepToolPart,
} from "./turn-tool-result-persistence.js";
import { handleToolCallAnomalyWarnings } from "./turn-tool-warnings.js";
import { recordTurnWaitBatch } from "./turn-wait-facts.js";
import { querySourceForTask } from "./turn-model-step-usage.js";

export async function executeToolCallsForModelStep(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: {
    assistantCreatedAt: number;
    assistantMessageId: MessageId;
    modelTraceContext: TraceContext;
    result: RuntimeModelTextResult;
    streamedToolResults?: StreamedToolExecutionResult[];
    toolCalls: ModelToolCall[];
  },
): Promise<"continue" | "break"> {
  const model = state.model;
  if (!model) {
    throw new Error("Model-backed tool execution requires the loop Model");
  }
  // 同时记录墙钟与单调时钟：macOS/Linux 休眠合盖期间单调时钟可能暂停，而供应商租约按墙钟过期。
  const batchStartedAtMonoMs = performance.now();
  let batchStartedAtWallMs = Date.now();
  for (const streamed of options.streamedToolResults ?? []) {
    const startedMs = streamed.result.startedAt.getTime();
    if (Number.isFinite(startedMs) && startedMs < batchStartedAtWallMs) {
      batchStartedAtWallMs = startedMs;
    }
  }
  const measureToolBatchDurationMs = () =>
    Math.max(0, Date.now() - batchStartedAtWallMs, performance.now() - batchStartedAtMonoMs);
  const coreToolCalls: ToolCall[] = options.toolCalls.map((tc) => ({
    ...(tc.inputError === undefined ? {} : { inputError: tc.inputError }),
    id: tc.id as ToolCallId,
    // Model step admission 已完成类型/ID 校验；这里保留可恢复的原始空白名称，
    // 让 executor 强制走 registry miss，而不是把 storage 占位值当成真实工具。
    name: tc.name,
    input: tc.input,
  }));
  const streamedResultsById = new Map(
    (options.streamedToolResults ?? []).map((entry) => [entry.toolCallId, entry]),
  );
  const toolCallById = new Map(coreToolCalls.map((toolCall) => [toolCall.id, toolCall]));
  const toolParts = new Map<string, ModelStepToolPart>();
  const pendingPartsToPersist: PendingToolPartInput[] = [];
  const pendingLedgerActions: Array<
    | {
        kind: "streamed_unrecorded";
        toolCall: ToolCall;
        streamed: StreamedToolExecutionResult;
      }
    | {
        kind: "deferred";
        toolCall: ToolCall;
        input: Record<string, unknown>;
      }
  > = [];
  for (const [declarationIndex, toolCall] of coreToolCalls.entries()) {
    const streamed = streamedResultsById.get(toolCall.id as ToolCallId);
    if (streamed) {
      toolParts.set(toolCall.id, {
        declarationIndex,
        partID: streamed.partID,
        input: streamed.input,
        startedAt: streamed.result.startedAt.getTime(),
      });
      if (streamed.ledgerRecorded === false) {
        pendingPartsToPersist.push({
          assistantMessageId: options.assistantMessageId,
          declarationIndex,
          input: streamed.input,
          partID: streamed.partID,
          toolCall,
          traceContext: options.modelTraceContext,
          model,
          metadata: mcpToolPartMetadata(this.registry.getMetadata(toolCall.name)?.mcpPresentation),
        });
        pendingLedgerActions.push({ kind: "streamed_unrecorded", toolCall, streamed });
      }
      continue;
    }
    const partID = createPartId();
    const normalizedInput = toRecordInput(toolCall.input);
    toolParts.set(toolCall.id, {
      declarationIndex,
      partID,
      input: normalizedInput,
      startedAt: Date.now(),
    });
    pendingPartsToPersist.push({
      assistantMessageId: options.assistantMessageId,
      declarationIndex,
      input: normalizedInput,
      partID,
      toolCall,
      traceContext: options.modelTraceContext,
      model,
      metadata: mcpToolPartMetadata(this.registry.getMetadata(toolCall.name)?.mcpPresentation),
    });
    pendingLedgerActions.push({ kind: "deferred", toolCall, input: normalizedInput });
  }
  await persistPendingToolParts(this, {
    assistantMessageId: options.assistantMessageId,
    items: pendingPartsToPersist,
    traceContext: options.modelTraceContext,
  });
  for (const action of pendingLedgerActions) {
    if (action.kind === "streamed_unrecorded") {
      await emitStreamingToolLedgerUpdate(this, state.events, options.modelTraceContext, {
        assistantMessageId: options.assistantMessageId,
        toolCall: action.toolCall,
        status: "tool_call_closed",
        executionTiming: "during_stream",
        input: action.streamed.input,
      });
      await emitSyntheticStreamedToolError(
        this,
        state.events,
        options.modelTraceContext,
        action.streamed.result,
      );
      continue;
    }
    await emitStreamingToolLedgerUpdate(this, state.events, options.modelTraceContext, {
      assistantMessageId: options.assistantMessageId,
      toolCall: action.toolCall,
      status: "tool_call_closed",
      input: action.input,
    });
  }

  // assistant tool_use 已经进入 history 后，Stop 不能在 tool result
  // 创建前直接抛出。继续把 aborted signal 交给 executor，由现有取消路径为
  // 每个 tool call 生成 ToolCancelled result，再由 turn loop 感知 abort。
  const schedule = await this.scheduleTools(coreToolCalls);
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.scheduleTools(coreToolCalls, this.toScheduleState(schedule)),
  );
  const pendingToolCalls = coreToolCalls.filter(
    (toolCall) => !streamedResultsById.has(toolCall.id as ToolCallId),
  );
  let pendingExecutionResults: ToolExecutionResult[] = [];
  state.turnMachine = new TurnMachineImpl(state.turnMachine.startToolExecution());
  if (pendingToolCalls.length > 0) {
    const pendingSchedule =
      pendingToolCalls.length === coreToolCalls.length
        ? schedule
        : await this.scheduleTools(pendingToolCalls);
    const scheduledEvents = await this.emitToolScheduledEvents(
      pendingToolCalls,
      pendingSchedule,
      options.assistantMessageId,
      options.modelTraceContext,
    );
    state.events.push(...scheduledEvents);
    for (const toolCall of pendingToolCalls) {
      await emitStreamingToolLedgerUpdate(this, state.events, options.modelTraceContext, {
        assistantMessageId: options.assistantMessageId,
        toolCall,
        status: "tool_queued",
        input: toolParts.get(toolCall.id)?.input,
      });
    }

    this.logger?.debug("Executing tools", {
      streamedToolCallCount: streamedResultsById.size,
      toolCallCount: pendingToolCalls.length,
      tools: pendingToolCalls.map((tc) => tc.name),
    });
    const captureGitShadow = shouldCaptureGitTurnShadowForCalls(pendingToolCalls, {
      workingDirectory: this.workingDirectory,
      workspaceRoot: this.workspaceRoot,
    });
    const beforeGitTree = captureGitShadow
      ? await (state.gitTurnShadowSession ??= createGitTurnShadowSession({
          logger: this.logger,
          workingDirectory: this.workingDirectory,
        })).snapshotBeforeBash(state.turnAbortSignal)
      : null;
    const execution = await this.executeTools(pendingToolCalls, pendingSchedule, {
      readBudget: state.readBudget,
      capabilityRequest: state.capabilityRequest,
      automationTurn: isAutomationMutationRestrictedTurn(state),
      automationId: state.automationId,
      signal: state.turnAbortSignal,
      traceContext: options.modelTraceContext,
      subagentModelOverride: state.subagentModelOverride,
      orchestration: state.orchestration,
      model: state.model,
      onToolStart: async (toolCallId) => {
        // 已取消的 batch 仍由 executor 返回 cancelled results，但不能把从未进入
        // handler 的 tool parts 误标记为 running。
        if (state.turnAbortSignal?.aborted) return;
        const toolCall = toolCallById.get(toolCallId as ToolCallId);
        if (!toolCall) return;
        const persisted = toolParts.get(toolCall.id);
        if (!persisted) return;
        persisted.startedAt = Date.now();
        const projectedToolName = projectToolNameForNonEmptyBoundary(toolCall.name);
        await this.persistPart(
          {
            id: persisted.partID,
            sessionID: this.sessionId,
            messageID: options.assistantMessageId,
            type: "tool",
            callID: toolCall.id,
            declarationIndex: persisted.declarationIndex,
            tool: projectedToolName.toolName,
            metadata: projectedToolName.metadata,
            state: {
              status: "running",
              input: persisted.input,
              title: projectedToolName.toolName,
              metadata:
                mcpToolPartMetadata(this.registry.getMetadata(toolCall.name)?.mcpPresentation) ??
                {},
              time: {
                start: persisted.startedAt,
              },
            },
          },
          options.modelTraceContext,
        );
        await emitStreamingToolLedgerUpdate(this, state.events, options.modelTraceContext, {
          assistantMessageId: options.assistantMessageId,
          toolCall,
          status: "tool_started",
          input: persisted.input,
          startedAt: new Date(persisted.startedAt),
        });
      },
    });
    pendingExecutionResults = execution.results;
    state.events.push(...execution.events);
    if (beforeGitTree && state.gitTurnShadowSession && !state.turnAbortSignal?.aborted) {
      const diffs = await state.gitTurnShadowSession.collectDiffAfterBash(
        beforeGitTree,
        state.turnAbortSignal,
      );
      if (diffs.length > 0) {
        const bashToolName = pendingToolCalls.some((tc) => tc.name === "Bash")
          ? "Bash"
          : "BashBatch";
        recordGitTurnDiffChanges(this.currentTurnFileChanges, diffs, bashToolName);
      }
    }
  }
  const resultById = new Map<string, ToolExecutionResult>();
  for (const streamed of streamedResultsById.values()) {
    resultById.set(streamed.result.toolCallId, streamed.result);
  }
  for (const pending of pendingExecutionResults) {
    resultById.set(pending.toolCallId, pending);
  }
  const results = coreToolCalls
    .map((toolCall) => resultById.get(toolCall.id))
    .filter((result): result is ToolExecutionResult => result !== undefined);
  for (const result of results) {
    recordBrowserTurnToolResult({
      output: result.output,
      sessionId: this.sessionId,
      toolName: result.toolName,
      turnId: state.turnId,
    });
  }
  await emitNestedModelUsageEvents(this, {
    events: state.events,
    results,
    traceContext: options.modelTraceContext,
  });
  for (const toolResult of results) {
    const resultContent = toolResult.success
      ? modelContentForToolResult(toolResult)
      : (toolResult.error?.message ?? stringifyToolResultOutput(toolResult));
    state.turnMachine = new TurnMachineImpl(
      state.turnMachine.completeTool(toolResult.toolCallId as ToolCallId, {
        success: toolResult.success,
        content: resultContent,
      }),
    );
  }
  state.turnMachine = new TurnMachineImpl(state.turnMachine.aggregateResults());
  this.logger?.debug("Tools executed", {
    resultCount: results.length,
    results: results.map((r) => ({
      toolName: r.toolName,
      success: r.success,
      output: typeof r.output === "string" ? r.output.substring(0, 50) : "[object]",
    })),
  });

  await persistModelStepToolResults.call(this, state, options, {
    results,
    toolParts,
    toolCallById,
    streamedResultsById,
  });

  await state.orchestration?.settle(results, this.dynamicWorkflowRunPort, state.turnAbortSignal);
  // 合并已流式完成和常规工具的结果后只记录一次。后续模型请求重试不重复收集。
  if (!state.turnAbortSignal?.aborted && querySourceForTask(this.config.taskType) === "main_turn") {
    recordTurnWaitBatch(
      state,
      results,
      this.config.workspaceIdentity?.trim() || this.workspaceRoot,
    );
  }
  const stopTurnResult = results.find((result) => result.turnControl?.stopTurnAfterResult === true);
  if (stopTurnResult) {
    await persistToolModelStepFinish(this, state, options);
    if (stopTurnResult.turnControl?.reason === "automation_create_limit") {
      // 上限错误只能由用户手动释放名额。把普通 error 继续交给模型，
      // 导致模型循环 List/Delete/Create，甚至尝试 Bash 绕过。当前 turn 只保留一次文本收口。
      state.automationCreateLimitReached = true;
      recordCompletedToolBatch(state, measureToolBatchDurationMs());
      this.logger?.info("Automation create limit switched turn to text-only response", {
        event: "automation.create_limit.text_only_continuation",
        module: "core.runtime",
        reason: stopTurnResult.turnControl.reason,
        status: "completed",
        toolCallId: stopTurnResult.toolCallId,
        toolName: stopTurnResult.toolName,
      });
      return "continue";
    }
    if (state.activeTurn) {
      await this.fallbackPendingGuidesToQueue({
        activeTurn: state.activeTurn,
        events: state.events,
        reasonCode: "guide.noToolBoundary",
        traceContext: state.turnTraceContext,
      });
    }
    this.logger?.info("Tool result requested turn stop", {
      event: "tool.turn_control.stop",
      module: "core.runtime",
      reason: stopTurnResult.turnControl?.reason,
      status: "completed",
      toolCallId: stopTurnResult.toolCallId,
      toolName: stopTurnResult.toolName,
    });
    if (state.activeTurn) state.activeTurn.steerable = false;
    state.turnMachine = new TurnMachineImpl(
      state.turnMachine.complete(state.modelResponse, "success"),
    );
    return "break";
  }

  await handleToolCallAnomalyWarnings(this, state, {
    modelTraceContext: options.modelTraceContext,
    toolCalls: options.toolCalls,
    results,
  });
  await persistToolModelStepFinish(this, state, options);
  await drainInlineGuideForNextRequest(this, state);
  recordCompletedToolBatch(state, measureToolBatchDurationMs());
  this.logger?.debug("After inject, message count", {
    compactToolTurnsSinceLastCompact: state.compactTracking?.toolTurnsSinceCompact,
    count: this.messageHistory.getMessageCount(),
    reactiveCompactAttemptedInCurrentModelStep: state.reactiveCompactAttemptedInCurrentModelStep,
  });
  return "continue";
}
