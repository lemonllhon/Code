import {
  contextPolicyObservationSchema,
  executionPolicyObservationSchema,
} from "@lcode/shared/provider-execution-policy";
import { persistAssistantContent } from "./assistant-content-persistence.js";
import { isOrdinaryChecklistReply } from "./turn-todo-review.js";
import {
  SessionEventType,
  getModelUsageTotalTokens,
  traceContextToLogContext,
  TurnMachineImpl,
} from "../deps.js";
import {
  createModelContextExceededFinishError,
  objectKeys,
  finalizeSuspiciousEmptyModelResult,
  isContextExceededFinishReason,
  isSuspiciousEmptyModelResult,
  readRawFinishReason,
  throwIfTurnAborted,
  buildTurnFileChangeSummary,
} from "../helpers/index.js";
import type { RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { executeToolCallsForModelStep } from "./turn-tools.js";
import {
  finishModelStepWithoutToolCalls,
  persistCompletedAssistantStep,
  persistOutputTokenLimitErrorCarrier,
} from "./turn-stop.js";
import { recordModelHistoryRound, type RegularTurnLoopState } from "./turn-loop-state.js";
import {
  resolveMaxTurnsWrapUpDisposition,
  suppressLocalTerminalToolCalls,
} from "./turn-budget-wrapup.js";
import { recordMainTurnCacheHitUsage, recordMainTurnModelUsage } from "./turn-model-step-usage.js";
import {
  appendIncompleteEmptyContinuation,
  appendOutputTokenContinuation,
  classifyIncompleteEmptyContinuation,
  classifyOutputTokenContinuation,
  commitAssistantToTurnRequest,
  completeOutputTokenRecovery,
  createContinuationExhaustedError,
  MAX_INCOMPLETE_EMPTY_CONTINUATIONS,
} from "./turn-output-token-continuation.js";
import { hasExecutionFailoverTarget } from "./model-failover-router.js";
import type {
  ModelStepExecution,
  ModelStepOptions,
  ModelStepResult,
} from "./turn-model-step-types.js";
import { closeFailedModelStepAndActivateFailover } from "./turn-model-step-failover.js";
import { recoverModelStepAfterContextExceeded } from "./turn-model-step-compact.js";
import { persistWorkspaceGitTurnDiffEntry } from "./workspace-git-turn-diff-persistence.js";

export async function commitModelStepResult(
  this: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: ModelStepOptions,
  execution: ModelStepExecution,
  result: RuntimeModelTextResult,
): Promise<ModelStepResult> {
  const {
    assistantCreatedAt,
    assistantMessageId,
    assistantPersistenceAnchor,
    executionContextWindow,
    executionModelSelection,
    model,
    modelStartedAt,
    modelStepIndex,
    modelTraceContext,
    networkEventStartIndex,
    querySource,
    streamingToolCoordinator,
  } = execution;
  state.modelResponse = result.text;
  state.modelStepCount += 1;
  state.tokenCount += getModelUsageTotalTokens(result.usage);

  if (result.usage.cacheReadTokens && result.usage.cacheReadTokens > 0) {
    this.messageHistory.setCacheHit(result.usage.cacheReadTokens);
  }

  const extractedToolCalls = this.extractToolCallsFromResult(result);
  const providerToolCallCount = extractedToolCalls.length;
  const { skipRecoveryForTerminal, maxTurnsTerminal, hallucinatedToolsDropped, toolCalls } =
    suppressLocalTerminalToolCalls(this, state, extractedToolCalls);
  const usage = result.usage ?? {};
  const responseLength = state.modelResponse.length;
  const rawFinishReason = readRawFinishReason(result.providerMetadata);
  // Automation create-limit 或幻觉工具被拦截时不续跑 output-token continuation；
  // maxTurns 正常收口步仍允许因 length 截断续写，避免长报告腰斩。
  const outputTokenContinuation = skipRecoveryForTerminal
    ? "none"
    : classifyOutputTokenContinuation({
        continuationCount: state.turnRequestState.outputTokenContinuationCount,
        finishReason: result.finishReason,
        rawFinishReason,
        toolCallCount: providerToolCallCount,
      });
  this.logger?.info("Model response diagnostics", {
    ...traceContextToLogContext(modelTraceContext),
    event: "model.response.diagnostics",
    finishReason: result.finishReason,
    module: "core.runtime",
    providerMetadataKeys: objectKeys(result.providerMetadata),
    rawFinishReason,
    responseEmpty: responseLength === 0,
    responseLength,
    status: "completed",
    toolCallCount: toolCalls.length,
    usageCacheReadTokens: usage.cacheReadTokens,
    usageCacheWriteTokens: usage.cacheWriteTokens,
    usageInputTokens: usage.inputTokens,
    usageOutputTokens: usage.outputTokens,
    usageReasoningTokens: usage.reasoningTokens,
    usageTotalTokens: usage.totalTokens,
  });
  if (
    !skipRecoveryForTerminal &&
    outputTokenContinuation === "none" &&
    toolCalls.length === 0 &&
    isContextExceededFinishReason(result.finishReason, rawFinishReason)
  ) {
    // 先于 suspicious-empty 识别 overflow，确保 reactive compact 可触发。
    const contextError = createModelContextExceededFinishError({
      finishReason: result.finishReason,
      rawFinishReason,
    });
    if (
      await recoverModelStepAfterContextExceeded.call(
        this,
        state,
        contextError,
        modelStepIndex,
        options.requestEntries,
        options.archiveReadAvailable,
      )
    ) {
      return "continue";
    }
    if (
      hasExecutionFailoverTarget(this, state) &&
      (
        await closeFailedModelStepAndActivateFailover.call(this, state, {
          assistantCreatedAt,
          assistantMessageId,
          model,
          modelTraceContext,
          reasonCode: "provider.context_capacity",
        })
      ).activated
    ) {
      return "continue";
    }
    throw contextError;
  }
  if (
    !skipRecoveryForTerminal &&
    outputTokenContinuation === "none" &&
    isSuspiciousEmptyModelResult(result.finishReason, responseLength, toolCalls.length, usage)
  ) {
    this.logger?.warn("Model returned an empty non-stop result", {
      ...traceContextToLogContext(modelTraceContext),
      event: "model.response.suspicious_empty",
      finishReason: result.finishReason,
      module: "core.runtime",
      rawFinishReason,
      responseLength,
      status: "completed",
      toolCallCount: toolCalls.length,
      usageTotalTokens: usage.totalTokens,
    });
    finalizeSuspiciousEmptyModelResult({
      finishReason: result.finishReason,
      model: executionModelSelection,
      providerMetadata: result.providerMetadata,
      rawFinishReason,
    });
  }
  const reasoningOnly =
    result.reasoningOnlyStop || state.turnRequestState.reasoningOnlyContinuationUsed;
  const incompleteEmptyContinuation =
    skipRecoveryForTerminal || outputTokenContinuation !== "none"
      ? "none"
      : classifyIncompleteEmptyContinuation({
          continuationCount: state.turnRequestState.incompleteEmptyContinuationCount ?? 0,
          reasoningOnlyStop: result.reasoningOnlyStop,
          reasoningOnlyContinuationUsed: state.turnRequestState.reasoningOnlyContinuationUsed,
          finishReason: result.finishReason,
          rawFinishReason,
          responseLength: reasoningOnly ? state.modelResponse.trim().length : responseLength,
          toolCallCount: providerToolCallCount,
        });
  const baseContinuation =
    outputTokenContinuation !== "none"
      ? ({ kind: "output_limit", decision: outputTokenContinuation } as const)
      : incompleteEmptyContinuation !== "none"
        ? ({ kind: "incomplete_empty", decision: incompleteEmptyContinuation } as const)
        : undefined;
  const wrapUpDisposition = resolveMaxTurnsWrapUpDisposition(this, state, {
    maxTurnsTerminal,
    hasActiveContinuation: baseContinuation !== undefined,
    hallucinatedToolsDropped,
    responseLength,
  });
  const activeContinuation =
    baseContinuation ??
    (wrapUpDisposition === "rescue"
      ? ({ kind: "max_turns_wrapup_rescue", decision: "continue" } as const)
      : undefined);
  // AI SDK 可能把非标准 output-limit 归一化为 other；Runtime 已确认恢复语义后，
  // live 事件与持久化必须统一使用 length，同时由上方 diagnostics 保留 provider 原始事实。
  if (outputTokenContinuation !== "none") result.finishReason = "length";
  // 待办专步的工具范围只对本次有效。落盘、完成事件和后续模型历史统一排除这一步的正文。
  if (options.checklistOnly && isOrdinaryChecklistReply(result)) state.modelResponse = "";
  await persistAssistantContent(this, {
    assistantMessageId,
    createdAt: modelStartedAt,
    reasoning: result.reasoning,
    text: state.modelResponse,
    traceContext: modelTraceContext,
  });

  const cacheHit =
    querySource === "main_turn" ? recordMainTurnCacheHitUsage(this, result.usage) : undefined;
  const supportsTurnFileChanges = querySource === "main_turn" || querySource === "subagent";
  const fileChanges =
    supportsTurnFileChanges && toolCalls.length === 0
      ? buildTurnFileChangeSummary(this.currentTurnFileChanges, {
          targetMessageId: state.userMessageId ? String(state.userMessageId) : undefined,
        })
      : undefined;
  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      content: state.modelResponse,
      // 桌面 continuous 实时事件附带 contextWindow，供长任务 context meter 实时计算。
      ...(executionContextWindow !== undefined ? { contextWindow: executionContextWindow } : {}),
      contextSample: {
        ...(contextPolicyObservationSchema.safeParse(result.providerMetadata?.contextPolicy).success
          ? {
              contextPolicy: contextPolicyObservationSchema.parse(
                result.providerMetadata?.contextPolicy,
              ),
            }
          : {}),
        ...(executionPolicyObservationSchema.safeParse(result.providerMetadata?.executionPolicy)
          .success
          ? {
              privacy: executionPolicyObservationSchema.parse(
                result.providerMetadata?.executionPolicy,
              ),
            }
          : {}),
        assistantMessageId,
        providerId: String(model.providerId),
        modelId: String(model.modelId),
      },
      querySource,
      stopReason: result.finishReason,
      usage: result.usage,
      ...(cacheHit ? { cacheHit } : {}),
      ...(fileChanges ? { fileChanges } : {}),
      ...(querySource === "main_turn" && result.contextUsageBreakdown
        ? { contextUsageBreakdown: result.contextUsageBreakdown }
        : {}),
      toolCallCount: toolCalls.length,
    },
    modelTraceContext,
  );
  await this.appendEvent(modelCompleteEvent, modelTraceContext);
  state.events.push(modelCompleteEvent);
  if (fileChanges) {
    await persistWorkspaceGitTurnDiffEntry(
      this,
      modelCompleteEvent,
      state.userMessageId,
      fileChanges,
      modelTraceContext,
    );
  }
  this.lastAssistantCompletedAtMs = Date.now();
  await recordMainTurnModelUsage(this, state, {
    assistantMessageId,
    model,
    modelTraceContext,
    networkEventStartIndex,
    result,
    startedAt: modelStartedAt,
    status: "completed",
    toolCallCount: toolCalls.length,
  });
  state.turnMachine = new TurnMachineImpl(
    state.turnMachine.receiveModelResponse(state.modelResponse),
  );
  throwIfTurnAborted(state.turnAbortSignal);

  this.logger?.info("Model request completed", {
    ...traceContextToLogContext(modelTraceContext),
    durationMs: Date.now() - modelStartedAt,
    event: "model.request.completed",
    module: "core.runtime",
    status: "completed",
    totalTokens: state.tokenCount,
    toolCallCount: toolCalls.length,
  });

  const executableToolCalls = toolCalls.filter((toolCall) => !toolCall.providerExecuted);
  const streamedToolResults = await streamingToolCoordinator.drain(executableToolCalls);
  if (toolCalls.length > 0) state.continuedAnswerParts = undefined;
  if (activeContinuation) {
    if (activeContinuation.kind === "incomplete_empty") {
      this.logger?.warn("Model response ended unexpectedly without text or tool calls", {
        ...traceContextToLogContext(modelTraceContext),
        continuationCount: state.turnRequestState.incompleteEmptyContinuationCount ?? 0,
        decision: activeContinuation.decision,
        event: "model.response.incomplete_empty",
        finishReason: result.finishReason,
        maxContinuations: reasoningOnly ? 1 : MAX_INCOMPLETE_EMPTY_CONTINUATIONS,
        module: "core.runtime",
        rawFinishReason,
        reasoningBlockCount: result.reasoning?.length ?? 0,
        status: "completed",
        usageInputTokens: usage.inputTokens,
        usageOutputTokens: usage.outputTokens,
        usageReasoningTokens: usage.reasoningTokens,
      });
    }
    // 召回和续写已在当轮工作集；发送时注入的项目指令若回灌，续步会重复携带旧版本。
    const assistantCommitted = await persistCompletedAssistantStep(this, state, {
      assistantPersistenceAnchor,
      assistantCreatedAt,
      assistantMessageId,
      includeEmptyAssistant: false,
      modelTraceContext,
      result,
    });
    if (assistantCommitted) recordModelHistoryRound(state);
    if (activeContinuation.decision === "continue") {
      if (activeContinuation.kind === "output_limit") {
        if (assistantCommitted) (state.continuedAnswerParts ??= []).push(state.modelResponse);
        appendOutputTokenContinuation(state.turnRequestState);
      } else if (activeContinuation.kind === "incomplete_empty") {
        appendIncompleteEmptyContinuation(state.turnRequestState, result.reasoningOnlyStop);
      }
      state.reactiveCompactAttemptedInCurrentModelStep = false;
      state.turnMachine = new TurnMachineImpl(state.turnMachine.aggregateResults());
      return "output_continuation";
    }

    const { error: exhaustedError, persistedError } = createContinuationExhaustedError({
      kind: activeContinuation.kind,
      reasoningOnlyContinuationUsed: reasoningOnly,
      finishReason: result.finishReason,
      rawFinishReason,
    });
    completeOutputTokenRecovery(state.turnRequestState);
    await persistOutputTokenLimitErrorCarrier(this, state, {
      error: persistedError,
      finishReason: result.finishReason,
      model,
      modelTraceContext,
    });
    if (state.activeTurn) state.activeTurn.steerable = false;
    // 上游 query loop 会把 max_output_tokens API-error assistant 交给外层；这里复用
    // 既有 ModelError -> TurnError 收口表达同一实时错误，同时只结束当前 Turn command。
    throw exhaustedError;
  }
  completeOutputTokenRecovery(state.turnRequestState);
  // 只有跨过恢复/续跑分支真正进入终结或工具批次的步骤，才计入 maxTurns 预算消耗。
  state.budgetedModelStepCount = (state.budgetedModelStepCount ?? 0) + 1;
  if (executableToolCalls.length === 0) {
    return await finishModelStepWithoutToolCalls.call(this, state, {
      assistantPersistenceAnchor,
      assistantCreatedAt,
      assistantMessageId,
      modelTraceContext,
      result,
    });
  }

  state.toolCallCount += executableToolCalls.length;
  // 合并修复：工具调用 assistant 必须同时进入 canonical history 与本轮 request history。
  // 只写 canonical history 会让紧随其后的工具结果失去对应 assistant tool-call。
  if (commitAssistantToTurnRequest(this, state, result, executableToolCalls)) {
    recordModelHistoryRound(state);
  }
  return await executeToolCallsForModelStep.call(this, state, {
    assistantCreatedAt,
    assistantMessageId,
    modelTraceContext,
    result,
    toolCalls: executableToolCalls,
    streamedToolResults,
  });
}
