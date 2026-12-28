import { outputTokenFallbackForAttempt } from "./output-token-rejection.js";
import { ModelRetryReason } from "@lcode/contracts";
import {
  classifyModelFailure,
  inspectProviderFailure,
  type ClassifiedModelFailure,
} from "./failure-classifier.js";
import { getResponseHeaders, unwrapRetryError } from "./failure-inspection.js";
import { retryBudgetMaxAttempts } from "./retry-budget.js";
import { isExpiredOAuthTicket } from "./oauth-ticket-retry.js";
import { AGY_EMPTY_RESPONSE } from "./failure-provider-business-codes.js";
import { shouldReportRoutingFailure } from "./routing-feedback.js";
import { createDeferredRetryYieldGate } from "./runner-failover-yield.js";
import { sanitizeModelNetworkHeaders } from "./runner-network-headers.js";
import {
  calculateRetryDelay,
  logRetryDelayDecision,
  sleep,
  TerminalStreamChunkError,
  toAdapterError,
} from "./runner-retry.js";
import { publishModelStatus } from "./runner-status.js";
import { modelFailureStatusFields } from "./runner-telemetry.js";

import { canFailoverOAuthAccount, canRotateApiKey } from "./api-key-retry.js";
import { publishRetryScheduledStatus, statusPublishOptions } from "./runner-attempt-status.js";
import { streamChunkResult } from "./runner-stream-boundary.js";
import type { StreamChunkInput, StreamChunkResult } from "./runner-stream-chunk-state.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import { reasoningFailureForAttempt } from "./runner-reasoning-failure.js";
import { speedFailureAttributionForAttempt } from "./runner-speed-fallback.js";

export async function handleStreamErrorEvent(
  input: StreamChunkInput,
  error: unknown,
): Promise<StreamChunkResult> {
  // SDK 会把 Host 的 HTTP 准入拒绝包装成 error chunk，交给外层 Runner 统一持有重领次数。
  if (isExpiredOAuthTicket(unwrapRetryError(error))) throw error;
  // SSE error 事件和直接抛出的 HTTP 异常都交给外层 Runner，避免各自获得一次空响应重试。
  const providerErrorCode = inspectProviderFailure(error).providerErrorCode;
  if (providerErrorCode === AGY_EMPTY_RESPONSE) throw error;
  const reasoningFailure = reasoningFailureForAttempt(
    input.input.request,
    input.input.resolved,
    error,
  );
  // SDK 把连接阶段的 HTTP 输出上限拒绝也包装成流式 error chunk。交给同一个 Runner 失败分支结算。
  if (
    !reasoningFailure &&
    !input.emittedRetryBoundaryEvent &&
    outputTokenFallbackForAttempt(input.input.request, input.input.resolved, error)
  )
    throw error;
  const retryWithRepairedHistory =
    !reasoningFailure &&
    !input.emittedRetryBoundaryEvent &&
    input.repairThinkingSignatureRejection(error);
  const statusContext = retryWithRepairedHistory
    ? {
        ...input.statusContext,
        maxAttempts: retryBudgetMaxAttempts(
          input.input.request.modelRetryBudget,
          input.statusContext.maxAttempts + 1,
        ),
      }
    : input.statusContext;
  // 原因：consumeStreamAttempt 把 input.request 换成了单次 attemptRequest（其 abortSignal 归
  // attemptAbortController 所有），而 publishRetryScheduledStatus 会在 settleAttempt 中主动 abort 旧
  // attempt 以关闭旧流；若调用方未显式传入 abortSignal（值为 undefined）时用 ?? 回退到 attempt 信号，
  // 所有无外部 signal 的流式可重试错误仍会在退避前误报 cancelled。
  // 修复依据：显式区分字段是否存在，外层调用方取消信号与单次 attempt 清理信号严格分离。
  const requestAbortSignal =
    "requestAbortSignal" in input ? input.requestAbortSignal : input.input.request.abortSignal;
  const classified = classifyModelFailure(error, requestAbortSignal);
  const speedFailure = speedFailureAttributionForAttempt(
    input.input.request,
    input.input.resolved,
    error,
    classified,
  );
  const rawResponseHeaders = getResponseHeaders(unwrapRetryError(error));
  input.apiKeyAttempt?.observeFailure(
    classified.statusCode,
    rawResponseHeaders,
    input.emittedRetryBoundaryEvent,
    requestAbortSignal?.aborted,
    providerErrorCode,
  );
  if (shouldReportRoutingFailure(classified.routing, input.emittedRetryBoundaryEvent))
    await input.input.resolved.observeRoutingFailure?.(
      classified.statusCode,
      rawResponseHeaders,
      input.emittedRetryBoundaryEvent,
      requestAbortSignal?.aborted,
    );
  const failure: ClassifiedModelFailure = classified;
  const responseHeaders = sanitizeModelNetworkHeaders(rawResponseHeaders);
  const failureDecision = resolveStreamFailureDecision({
    attempt: input.retryBudgetAttempt,
    emittedRetryBoundaryEvent: input.emittedRetryBoundaryEvent,
    error,
    failure,
    maxAttempts: input.input.retry.maxAttempts,
    preserveProviderStreamBoundaries: input.input.request.preserveProviderStreamBoundaries,
    responseHeaders,
    retryBudget: input.input.request.modelRetryBudget,
    streamErrorChunkObserved: true,
  });
  const rotateRoute =
    !reasoningFailure &&
    (canRotateApiKey({
      apiKeyAttempt: input.apiKeyAttempt,
      error,
      signal: requestAbortSignal,
      outputCommitted: input.emittedRetryBoundaryEvent,
      retryBudget: input.input.request.modelRetryBudget,
      attempt: input.retryBudgetAttempt,
      maxAttempts: input.input.retry.maxAttempts,
    }) ||
      canFailoverOAuthAccount({
        responseHeaders: rawResponseHeaders,
        error,
        signal: requestAbortSignal,
        outputCommitted: input.emittedRetryBoundaryEvent,
        retryBudget: input.input.request.modelRetryBudget,
        attempt: input.retryBudgetAttempt,
        maxAttempts: input.input.retry.maxAttempts,
      }));
  if (reasoningFailure) {
    failure.retryable = false;
    failureDecision.canRetry = false;
  }
  if (rotateRoute) failureDecision.canRetry = true;
  if (retryWithRepairedHistory) {
    failureDecision.canRetry = true;
  }
  await publishModelStatus(
    {
      ...statusContext,
      attempt: input.attempt,
      durationMs: Date.now() - input.startedAt,
      message: failure.message,
      reason: failure.reason,
      requestHeaderCount: input.requestHeaderCount,
      requestHeaders: input.requestHeaders,
      responseHeaderCount: Object.keys(responseHeaders).length,
      responseHeaders,
      retryable: failureDecision.canRetry,
      statusCode: failure.statusCode,
      streamOutputCommitted: input.emittedRetryBoundaryEvent,
      ...modelFailureStatusFields(error, failure, "stream"),
      timestamp: new Date().toISOString(),
      type: "model_request_failed",
    },
    {
      ...statusPublishOptions(input.input, input.admission),
      failureError: unwrapRetryError(error),
    },
  );

  const settleAttempt = async () => {
    try {
      await input.beforeRetryYieldEvaluation();
    } catch (error) {
      // error chunk 由这里完成反馈，禁止外层 catch 把旧票据收口失败再当作一次模型失败写回。
      throw new TerminalStreamChunkError(
        toAdapterError(error, classifyModelFailure(error), statusContext, input.attempt, {
          errorPhase: "stream",
        }),
      );
    }
  };
  if (retryWithRepairedHistory) {
    await publishRetryScheduledStatus(
      input.input,
      statusContext,
      input.attempt,
      0,
      {
        ...failure,
        retryReason: ModelRetryReason.ReasoningSignatureRepair,
      },
      input.requestHeaders,
      responseHeaders,
      input.admission,
      settleAttempt,
    );
    return streamChunkResult({
      emittedError: true,
      retryScheduled: true,
    });
  }

  if (!failureDecision.canRetry) {
    logRetryDelayDecision({
      attempt: input.attempt,
      canRetry: false,
      failure,
      logger: input.input.logger,
      responseHeaders,
      statusContext,
    });
    return streamChunkResult({
      emittedError: true,
      terminalError: new TerminalStreamChunkError(
        toAdapterError(error, failure, statusContext, input.attempt, {
          ...failureDecision.context,
          errorPhase: "stream",
          ...(reasoningFailure ? { reasoningFailure } : speedFailure ? { speedFailure } : {}),
        }),
      ),
    });
  }

  const delayMs = rotateRoute
    ? 0
    : calculateRetryDelay(input.input.retry, input.retryBudgetAttempt, failure.retryAfterMs);
  logRetryDelayDecision({
    attempt: input.attempt,
    canRetry: failureDecision.canRetry,
    delayMs,
    failure,
    logger: input.input.logger,
    responseHeaders,
    statusContext,
  });

  await publishRetryScheduledStatus(
    input.input,
    statusContext,
    input.attempt,
    delayMs,
    failure,
    input.requestHeaders,
    responseHeaders,
    input.admission,
    settleAttempt,
  );
  // Note: AI SDK can surface pre-output APICallError as an error chunk;
  // retry it here so protocol clients still receive the normal apiRetry status updates.
  try {
    await sleep(delayMs, requestAbortSignal);
  } catch (sleepError) {
    const sleepFailure = classifyModelFailure(sleepError, requestAbortSignal);
    // SSE error chunk 在 helper 内等待 retry；取消发生时 iterator 仍存在，
    // 外层仅按 iterator 判断会误记为 stream。先在真实等待边界写入 connect 事实。
    await publishModelStatus(
      {
        ...statusContext,
        attempt: input.attempt,
        durationMs: Date.now() - input.startedAt,
        message: sleepFailure.message,
        reason: sleepFailure.reason,
        requestHeaderCount: input.requestHeaderCount,
        requestHeaders: input.requestHeaders,
        retryable: false,
        ...modelFailureStatusFields(sleepError, sleepFailure, "connect"),
        timestamp: new Date().toISOString(),
        type: "model_request_failed",
      },
      { ...statusPublishOptions(input.input), failureError: unwrapRetryError(sleepError) },
    );
    // 旧 attempt 已在退避前结束；取消只发布当前等待终态，不能让外层再次反馈已结束/未派发租约。
    throw new TerminalStreamChunkError(
      toAdapterError(sleepError, sleepFailure, statusContext, input.attempt, {
        errorPhase: "connect",
      }),
    );
  }
  const finalRetryYieldGate = createDeferredRetryYieldGate(
    {
      attempt: input.attempt,
      canRetry: failureDecision.canRetry,
      consumedRetryAttempts: input.retryBudgetAttempt,
      failure,
      logger: input.input.logger,
      request: { ...input.input.request, abortSignal: requestAbortSignal },
      resolved: input.input.resolved,
    },
    toAdapterError(error, failure, statusContext, input.attempt, {
      ...failureDecision.context,
      errorPhase: "stream",
      retryYieldedToFailover: true,
    }),
  );
  if (await finalRetryYieldGate.shouldYield()) {
    return streamChunkResult({
      emittedError: true,
      terminalError: new TerminalStreamChunkError(finalRetryYieldGate.adapterError),
    });
  }
  return streamChunkResult({
    deferredRetryYield: finalRetryYieldGate,
    emittedError: true,
    retryScheduled: true,
  });
}
