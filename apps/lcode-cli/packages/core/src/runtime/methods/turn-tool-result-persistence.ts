import { isPreservedToolDeferral } from "@lcode/shared";
import { createPartId, traceContextToLogContext } from "../deps.js";
import type {
  MessageId,
  ToolCallId,
  TraceContext,
  ToolCall,
  ToolExecutionResult,
} from "../deps.js";
import {
  createStreamRecoveryAnchorId,
  emitStreamRecoveryAnchor,
  emitStreamingToolLedgerUpdate,
  isErrorForToolResult,
  isTurnCancellationError,
  modelContentForToolResult,
  stringifyToolResultOutput,
} from "../helpers/index.js";
import { persistToolResultMediaAttachments } from "../helpers/tool-result-media-persistence.js";
import type { StreamedToolExecutionResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { projectToolNameForNonEmptyBoundary } from "./tool-part-persistence.js";
import { completedToolPartMetadata, mcpToolPartMetadata } from "./tool-part-metadata.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { recordToolUsageFromResult } from "./turn-tool-usage.js";
import { nextTodoReview } from "./turn-todo-review.js";
import { observeTaskResults } from "./turn-task-feedback.js";
import { createRuntimeToolResultEntry } from "../../agent/message-history.js";
import {
  assertTurnRequestBranch,
  commitTurnRequestEntries,
} from "./turn-output-token-continuation.js";

export type ModelStepToolPart = {
  partID: ReturnType<typeof createPartId>;
  declarationIndex: number;
  input: Record<string, unknown>;
  startedAt: number;
};

export async function persistModelStepToolResults(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: { assistantMessageId: MessageId; modelTraceContext: TraceContext },
  batch: {
    results: ToolExecutionResult[];
    toolParts: Map<string, ModelStepToolPart>;
    toolCallById: Map<string, ToolCall>;
    streamedResultsById: Map<ToolCallId, StreamedToolExecutionResult>;
  },
): Promise<void> {
  const { results, toolParts, toolCallById, streamedResultsById } = batch;
  this.logger?.debug("Injecting tool results", { resultCount: results.length });
  let deferredCheckpointCancellation: unknown;
  for (const result of results) {
    assertTurnRequestBranch(this, state.turnRequestState);
    await recordToolUsageFromResult(this, result, options.modelTraceContext);
    assertTurnRequestBranch(this, state.turnRequestState);
    const content = stringifyToolResultOutput(result);
    const isError = isErrorForToolResult(result);
    const completedMetadata = result.success
      ? completedToolPartMetadata(result, isError)
      : undefined;
    const projectedResultToolName = projectToolNameForNonEmptyBoundary(result.toolName);
    const persisted = toolParts.get(result.toolCallId);
    if (persisted) {
      const mediaPersistence = await persistToolResultMediaAttachments({
        artifactStore: this.artifactStore,
        assistantMessageId: options.assistantMessageId,
        content: modelContentForToolResult(result),
        sessionId: this.sessionId,
        sessionStore: this.sessionStore,
        signal: state.turnAbortSignal,
        toolCallId: result.toolCallId,
        toolName: result.toolName,
        traceContext: options.modelTraceContext,
        turnId: state.turnId,
      });
      assertTurnRequestBranch(this, state.turnRequestState);
      await this.persistPart(
        {
          id: persisted.partID,
          sessionID: this.sessionId,
          messageID: options.assistantMessageId,
          type: "tool",
          callID: result.toolCallId,
          declarationIndex: persisted.declarationIndex,
          tool: projectedResultToolName.toolName,
          metadata: projectedResultToolName.metadata,
          state: result.success
            ? {
                status: "completed",
                input: persisted.input,
                output: content,
                title: projectedResultToolName.toolName,
                metadata: {
                  ...completedMetadata,
                  ...(mediaPersistence
                    ? { modelContentLayout: mediaPersistence.modelContentLayout }
                    : {}),
                },
                time: {
                  start: result.startedAt.getTime(),
                  end: result.completedAt.getTime(),
                },
                ...(mediaPersistence ? { attachments: mediaPersistence.attachments } : {}),
              }
            : {
                status: "error",
                input: persisted.input,
                error: result.error?.message ?? content,
                // 返回失败也可能携带结构化内容和媒体；冷恢复必须保留同一反馈，不能只剩通用错误。
                metadata: {
                  ...mcpToolPartMetadata(
                    this.registry.getMetadata(result.toolName)?.mcpPresentation,
                  ),
                  ...(isPreservedToolDeferral(result.error?.type)
                    ? { errorType: result.error.type }
                    : {}),
                  ...(result.error?.failureReason
                    ? { failureReason: result.error.failureReason }
                    : {}),
                  modelContent: content,
                  ...(result.readFileStateInvalidation
                    ? { readFileStateInvalidation: result.readFileStateInvalidation }
                    : {}),
                  ...(mediaPersistence
                    ? { modelContentLayout: mediaPersistence.modelContentLayout }
                    : {}),
                },
                ...(mediaPersistence ? { attachments: mediaPersistence.attachments } : {}),
                time: {
                  start: result.startedAt.getTime(),
                  end: result.completedAt.getTime(),
                },
              },
        },
        options.modelTraceContext,
      );
    }
    // 持久化包含 await；期间若发生分支切换，不能继续展开能力、发 checkpoint 或回灌结果。
    assertTurnRequestBranch(this, state.turnRequestState);
    // 只有原 tool part 成功写入后才推进下一请求视图；持久化失败不会留下已展开的内存事实。
    if (
      persisted &&
      result.success &&
      result.toolName === "ToolSearch" &&
      result.capabilityDiscovery &&
      !state.turnAbortSignal.aborted
    ) {
      state.capabilityExposure?.commit(result.capabilityDiscovery);
    }
    this.logger?.debug("addToolResult", {
      toolCallId: result.toolCallId,
      toolName: result.toolName,
      success: result.success,
      contentLength: content.length,
    });
    commitTurnRequestEntries(this, state.turnRequestState, [
      createRuntimeToolResultEntry(
        result.toolCallId,
        result.toolName,
        modelContentForToolResult(result),
        isError,
        {
          capabilityDiscovery:
            result.success && result.toolName === "ToolSearch"
              ? result.capabilityDiscovery
              : undefined,
          readFileState: result.readFileStateMetadata,
          protectToolResult: !persisted || completedMetadata?.modelResult?.bashTerminal === false,
        },
      ),
    ]);
    try {
      // checkpoint 是 tool result 闭合后的附加操作。Stop 若在这里
      // 触发，必须先继续提交所有 sibling tool results，不能提前进入 reminder flush。
      await this.emitFileMutationCheckpoint({
        abortSignal: state.turnAbortSignal,
        events: state.events,
        messageId: state.userMessageId,
        result,
        toolMessageId: options.assistantMessageId,
        traceContext: options.modelTraceContext,
      });
    } catch (error) {
      if (!isTurnCancellationError(error, state.turnAbortSignal)) throw error;
      deferredCheckpointCancellation ??= error;
      continue;
    }
    assertTurnRequestBranch(this, state.turnRequestState);
    const toolCall = toolCallById.get(result.toolCallId as ToolCallId);
    if (toolCall) {
      const resultPartId = persisted?.partID;
      const recoveryAnchorId = createStreamRecoveryAnchorId(
        options.assistantMessageId,
        result.toolCallId as ToolCallId,
      );
      await emitStreamRecoveryAnchor(this, state.events, options.modelTraceContext, {
        assistantMessageId: options.assistantMessageId,
        toolCallId: result.toolCallId as ToolCallId,
        toolName: projectedResultToolName.toolName,
        success: result.success,
        resultPartId,
        committedAt: result.completedAt,
      });
      assertTurnRequestBranch(this, state.turnRequestState);
      await emitStreamingToolLedgerUpdate(this, state.events, options.modelTraceContext, {
        assistantMessageId: options.assistantMessageId,
        toolCall,
        status: "tool_result_committed",
        executionTiming: streamedResultsById.has(result.toolCallId as ToolCallId)
          ? "during_stream"
          : "end_of_stream",
        input: persisted?.input,
        startedAt: result.startedAt,
        committedAt: result.completedAt,
        resultPartId,
        recoveryAnchorId,
      });
    }
    assertTurnRequestBranch(this, state.turnRequestState);
    await enqueueFollowUpUserInputFromToolResult.call(
      this,
      state,
      result,
      options.modelTraceContext,
    );
  }

  if (deferredCheckpointCancellation) {
    throw deferredCheckpointCancellation;
  }
  state.todoReview = nextTodoReview(state.todoReview, results);
  observeTaskResults(state, results);
}

async function enqueueFollowUpUserInputFromToolResult(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  result: ToolExecutionResult,
  traceContext: TraceContext,
): Promise<void> {
  const followUp = result.followUpUserInput;
  if (!followUp) return;

  const input = followUp.input.trim();
  if (!input) return;

  const steerResult = await this.steerTurn({
    delivery: "guide",
    expectedTurnId: state.activeTurn?.turnId,
    input,
    source: followUp.reasonSource,
    traceContext,
  });

  if (steerResult.kind === "queued") {
    this.logger?.debug("Queued follow-up user input from tool result", {
      ...traceContextToLogContext(traceContext),
      event: "tool.follow_up_user_input.queued",
      module: "core.runtime",
      pendingInputId: steerResult.pendingInputId,
      reasonSource: followUp.reasonSource,
      status: "waiting",
      toolCallId: result.toolCallId,
      toolName: result.toolName,
    });
    return;
  }

  // ExitPlanMode 审批反馈必须升级成真实 user message；
  // 如果这里被拒绝，说明 active turn 状态异常或输入超过 steer 限制，不能静默吞掉。
  this.logger?.warn("Failed to queue follow-up user input from tool result", {
    ...traceContextToLogContext(traceContext),
    activeTurnId: steerResult.activeTurnId,
    event: "tool.follow_up_user_input.rejected",
    module: "core.runtime",
    reason: steerResult.reason,
    reasonSource: followUp.reasonSource,
    status: "failed",
    toolCallId: result.toolCallId,
    toolName: result.toolName,
  });
}
