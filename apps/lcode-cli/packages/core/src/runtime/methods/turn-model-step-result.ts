import {
  contextPolicyObservationSchema,
  executionPolicyObservationSchema,
} from "@lcode/shared/provider-execution-policy";
import { persistAssistantContent } from "./assistant-content-persistence.js";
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
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { recordModelHistoryRound } from "./turn-loop-state.js";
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

  let toolCalls = this.extractToolCallsFromResult(result);
  const providerToolCallCount = toolCalls.length;
  const localTerminalResponse = state.automationCreateLimitReached === true;
  if (state.automationCreateLimitReached && toolCalls.length > 0) {
    // 即使 provider 在 tools=[] 后仍幻觉出工具调用，也不能重新进入执行器；
    // 上限命中后的当前用户 turn 已经是纯文本终止边界。
    this.logger?.warn("Ignored tool calls after automation create limit was reached", {
      event: "automation.create_limit.tool_calls_ignored",
      module: "core.runtime",
      status: "completed",
      toolCallCount: toolCalls.length,
    });
    toolCalls = [];
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
  } else if (state.automationCreateLimitReached && state.modelResponse.trim().length === 0) {
    state.modelResponse = buildAutomationCreateLimitFallback(state.input);
  }
  const usage = result.usage ?? {};
  const responseLength = state.modelResponse.length;
  const rawFinishReason = readRawFinishReason(result.providerMetadata);
  // Automation create-limit 已经接管当前响应的终止语义；若在清空
  // provider tool calls 后仍重新解释 length/context reason，纯文本终态会再续跑 3 次。
  const outputTokenContinuation = localTerminalResponse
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
    !localTerminalResponse &&
    outputTokenContinuation === "none" &&
    toolCalls.length === 0 &&
    isContextExceededFinishReason(result.finishReason, rawFinishReason)
  ) {
    // 超窗 provider 可能返回空内容和 zero usage；必须先识别 overflow，
    // 否则会被 suspicious empty 包成普通 ModelError，后续 reactive compact 无法触发。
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
    !localTerminalResponse &&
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
  // AI SDK 可能把非标准 output-limit 归一化为 other；Runtime 已确认恢复语义后，
  // live 事件与持久化必须统一使用 length，同时由上方 diagnostics 保留 provider 原始事实。
  if (outputTokenContinuation !== "none") result.finishReason = "length";
  await persistAssistantContent(this, {
    assistantMessageId,
    createdAt: modelStartedAt,
    reasoning: result.reasoning,
    text: state.modelResponse,
    traceContext: modelTraceContext,
  });

  const cacheHit =
    querySource === "main_turn" ? recordMainTurnCacheHitUsage(this, result.usage) : undefined;
  // subagent 的文件 checkpoint 已经持久化，但旧 gate 只允许 main_turn 把
  // 汇总写入 ModelComplete，导致 child 详情无法从权威事件恢复摘要和撤销入口。
  const supportsTurnFileChanges = querySource === "main_turn" || querySource === "subagent";
  const fileChanges =
    supportsTurnFileChanges && toolCalls.length === 0
      ? buildTurnFileChangeSummary(this.currentTurnFileChanges)
      : undefined;
  const modelCompleteEvent = this.createEvent(
    SessionEventType.ModelComplete,
    {
      content: state.modelResponse,
      // 桌面 continuous 实时事件只携带当前 model_complete payload。
      // 如果主轮次只发 usage 不发 contextWindow，旧 task stream 无法生成 usage_update，
      // 长程任务中输入栏会拿不到 context meter 的 size 而隐藏。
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
  const incompleteEmptyContinuation =
    localTerminalResponse || outputTokenContinuation !== "none"
      ? "none"
      : classifyIncompleteEmptyContinuation({
          continuationCount: state.turnRequestState.incompleteEmptyContinuationCount ?? 0,
          finishReason: result.finishReason,
          rawFinishReason,
          responseLength,
          toolCallCount: providerToolCallCount,
        });
  const activeContinuation =
    outputTokenContinuation !== "none"
      ? ({ kind: "output_limit", decision: outputTokenContinuation } as const)
      : incompleteEmptyContinuation !== "none"
        ? ({ kind: "incomplete_empty", decision: incompleteEmptyContinuation } as const)
        : undefined;
  if (activeContinuation) {
    if (activeContinuation.kind === "incomplete_empty") {
      this.logger?.warn("Model response ended unexpectedly without text or tool calls", {
        ...traceContextToLogContext(modelTraceContext),
        continuationCount: state.turnRequestState.incompleteEmptyContinuationCount ?? 0,
        decision: activeContinuation.decision,
        event: "model.response.incomplete_empty",
        finishReason: result.finishReason,
        maxContinuations: MAX_INCOMPLETE_EMPTY_CONTINUATIONS,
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
      } else {
        // 根因：上游流在仅输出少量思考后以 finishReason=other/unknown/error 提前断开，
        // 非零用量绕过 adapter/core 零用量保护，此前会静默结束为空回复。
        // 修复依据：在步骤提交边界复用 turn-local continuation 自动续跑（最多 2 次），
        // 保留前序推理与前缀缓存，耗尽时显式抛出可重试错误而非静默 completed。
        appendIncompleteEmptyContinuation(state.turnRequestState);
      }
      state.reactiveCompactAttemptedInCurrentModelStep = false;
      state.turnMachine = new TurnMachineImpl(state.turnMachine.aggregateResults());
      return "output_continuation";
    }

    const { error: exhaustedError, persistedError } = createContinuationExhaustedError({
      kind: activeContinuation.kind,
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
  const toolStepResult = await executeToolCallsForModelStep.call(this, state, {
    assistantCreatedAt,
    assistantMessageId,
    modelTraceContext,
    result,
    toolCalls: executableToolCalls,
    streamedToolResults,
  });
  return toolStepResult;
}

function buildAutomationCreateLimitFallback(input: string): string {
  if (/\p{Script=Han}/u.test(input)) {
    return "定时任务已达到 20 个上限，本次未创建。请前往“自动化”手动删除一个已有任务后重试。";
  }
  return "The limit of 20 scheduled tasks has been reached, so no task was created. Manually delete an existing task on the Automations page, then try again.";
}
