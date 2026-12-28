import { outputTokenFallbackForAttempt } from "./output-token-rejection.js";
import { limitEmptyResponseRetry } from "./empty-completion-retry.js";
import {
  ModelErrorCode,
  ModelFailureReason as ModelFailureReasonValue,
  ModelProtocolError,
  ModelRetryReason,
  type ModelRetryBudget,
} from "@lcode/contracts";
import {
  classifyModelFailure,
  inspectProviderFailure,
  type ClassifiedModelFailure,
} from "./failure-classifier.js";
import { getResponseHeaders, unwrapRetryError } from "./failure-inspection.js";
import { type AttemptAdmission } from "./request-admission.js";
import { retryBudgetMaxAttempts } from "./retry-budget.js";
import { prepareOAuthTicketRetry } from "./oauth-ticket-retry.js";
import { shouldReportRoutingFailure } from "./routing-feedback.js";
import { recordStreamTextDebug } from "./runner-debug.js";
import { logStreamFailureDiagnostics } from "./runner-diagnostics.js";
import {
  createDeferredRetryYieldGate,
  RetryYieldBeforeInvocationError,
} from "./runner-failover-yield.js";
import { sanitizeModelNetworkHeaders } from "./runner-network-headers.js";
import {
  calculateRetryDelay,
  logRetryDelayDecision,
  sleep,
  TerminalStreamChunkError,
  toAdapterError,
} from "./runner-retry.js";
import { RuntimeHeadersRefreshError } from "./runner-runtime-headers.js";
import { publishModelStatus } from "./runner-status.js";
import { reasoningFailureForAttempt } from "./runner-reasoning-failure.js";
import { speedFailureAttributionForAttempt } from "./runner-speed-fallback.js";
import { modelFailureStatusFields, readModelFailureErrorPhase } from "./runner-telemetry.js";

import { canFailoverOAuthAccount, canRotateApiKey } from "./api-key-retry.js";
import { publishRetryScheduledStatus, statusPublishOptions } from "./runner-attempt-status.js";
import { compatibilityRetryCount, type ModelRunnerRetryState } from "./runner-request-state.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import type {
  StreamAttemptState,
  StreamDebugOptions,
  StreamRunnerInput,
} from "./runner-stream-state.js";

type AttemptState = Pick<
  StreamAttemptState,
  | "attempt"
  | "retryBudgetAttempt"
  | "startedAt"
  | "emittedEvent"
  | "emittedRetryBoundaryEvent"
  | "emittedError"
  | "diagnostics"
  | "attemptRequest"
  | "statusContext"
  | "toolCallAssembler"
  | "streamIterator"
  | "attemptFailed"
  | "primaryFailureError"
  | "awaitIteratorClose"
  | "terminalStatusPublished"
  | "options"
  | "result"
  | "requestHeaders"
  | "requestHeaderCount"
  | "resolved"
  | "streamOutputCommitted"
>;
type RetryState = Pick<
  ModelRunnerRetryState,
  | "pendingRetryYield"
  | "fallbackOutputTokens"
  | "signatureRepairAttempted"
  | "oauthTicketReissued"
  | "emptyCompletionRetryCount"
>;

export async function handleStreamFailure(
  input: StreamRunnerInput,
  retryState: RetryState,
  state: AttemptState,
  admission: AttemptAdmission,
  error: unknown,
  debug: StreamDebugOptions,
  repairThinkingSignatureRejection: (error: unknown) => boolean,
  closeAttemptBeforeRetryYield: () => Promise<void>,
  retryBudget: ModelRetryBudget | undefined,
): Promise<boolean> {
  state.attemptFailed = true;
  if (error instanceof RetryYieldBeforeInvocationError) {
    throw error.adapterError;
  }
  if (debug.recordModelIO && state.options) {
    await recordStreamTextDebug({
      modelIoFullRetentionEnabled: input.modelIoFullRetentionEnabled,
      attempt: state.attempt,
      debugDir: input.debugDir,
      error,
      isDev: debug.isDev,
      normalizedToolCalls: state.toolCallAssembler.snapshotNormalizedToolCalls(),
      options: state.options,
      recordModelIO: debug.recordModelIO,
      request: state.attemptRequest,
      requestId: state.statusContext.requestId,
      resolved: state.resolved,
      result: state.result,
      startedAt: state.startedAt,
    });
  }
  if (error instanceof TerminalStreamChunkError) {
    state.awaitIteratorClose = true;
    throw error.adapterError;
  }
  if (
    error instanceof ModelProtocolError &&
    error.code === ModelErrorCode.ModelRequestAuthMissing
  ) {
    // stream 在 attempt try 内解析请求鉴权，过去会把网络前的类型化
    // 鉴权缺失错误重新归一化为通用请求失败；generate 则直接保留原始协议错误。
    throw error;
  }

  const completedAt = Date.now();
  const reasoningFailure = reasoningFailureForAttempt(state.attemptRequest, state.resolved, error);
  const fallbackTokens =
    !reasoningFailure &&
    retryState.fallbackOutputTokens === undefined &&
    !state.emittedRetryBoundaryEvent &&
    !state.streamOutputCommitted
      ? outputTokenFallbackForAttempt(state.attemptRequest, state.resolved, error)
      : undefined;
  retryState.fallbackOutputTokens ??= fallbackTokens;
  const retryWithRepairedHistory =
    !reasoningFailure &&
    !fallbackTokens &&
    !state.emittedRetryBoundaryEvent &&
    repairThinkingSignatureRejection(error);
  if (retryWithRepairedHistory || fallbackTokens) {
    state.statusContext = {
      ...state.statusContext,
      maxAttempts: retryBudgetMaxAttempts(
        retryBudget,
        input.retry.maxAttempts + compatibilityRetryCount(retryState),
      ),
    };
  }
  const classified = classifyModelFailure(error, input.request.abortSignal);
  const speedFailure = speedFailureAttributionForAttempt(
    state.attemptRequest,
    state.resolved,
    error,
    classified,
  );
  const rawResponseHeaders = getResponseHeaders(unwrapRetryError(error));
  const providerErrorCode = inspectProviderFailure(error).providerErrorCode;
  state.resolved.apiKeyAttempt?.observeFailure(
    classified.statusCode,
    rawResponseHeaders,
    state.streamOutputCommitted || state.emittedRetryBoundaryEvent,
    input.request.abortSignal?.aborted,
    providerErrorCode,
  );
  if (
    shouldReportRoutingFailure(
      classified.routing,
      state.streamOutputCommitted || state.emittedRetryBoundaryEvent,
    )
  )
    await state.resolved.observeRoutingFailure?.(
      classified.statusCode,
      rawResponseHeaders,
      state.streamOutputCommitted || state.emittedRetryBoundaryEvent,
      input.request.abortSignal?.aborted,
    );
  if (error instanceof RuntimeHeadersRefreshError) {
    classified.message = error.message;
    classified.retryable = false;
  }
  prepareOAuthTicketRetry({
    error: unwrapRetryError(error),
    failure: classified,
    request: input.request,
    retryState,
    outputCommitted: state.streamOutputCommitted || state.emittedRetryBoundaryEvent,
  });
  const failure: ClassifiedModelFailure = classified;
  const errorPhase =
    readModelFailureErrorPhase(error) ??
    (state.streamIterator === undefined ? "prepare" : "stream");
  state.awaitIteratorClose = failure.reason !== ModelFailureReasonValue.Cancelled;
  const responseHeaders = sanitizeModelNetworkHeaders(getResponseHeaders(unwrapRetryError(error)));
  const failureDecision = resolveStreamFailureDecision({
    attempt: state.retryBudgetAttempt,
    emittedRetryBoundaryEvent: state.emittedRetryBoundaryEvent,
    error,
    failure,
    maxAttempts: input.retry.maxAttempts,
    preserveProviderStreamBoundaries: input.request.preserveProviderStreamBoundaries,
    responseHeaders,
    retryBudget: retryBudget,
    streamIteratorCreated: state.streamIterator !== undefined,
    streamErrorChunkObserved: Boolean(
      state.diagnostics.lastErrorChunk || state.diagnostics.lastFinishChunk,
    ),
  });
  const rotateRoute =
    !reasoningFailure &&
    (canRotateApiKey({
      apiKeyAttempt: state.resolved.apiKeyAttempt,
      error,
      signal: input.request.abortSignal,
      outputCommitted: state.emittedRetryBoundaryEvent || state.streamOutputCommitted,
      retryBudget,
      attempt: state.retryBudgetAttempt,
      maxAttempts: input.retry.maxAttempts,
    }) ||
      canFailoverOAuthAccount({
        responseHeaders: rawResponseHeaders,
        error,
        signal: input.request.abortSignal,
        outputCommitted: state.emittedRetryBoundaryEvent || state.streamOutputCommitted,
        retryBudget,
        attempt: state.retryBudgetAttempt,
        maxAttempts: input.retry.maxAttempts,
      }));
  if (reasoningFailure) {
    failure.retryable = false;
    failureDecision.canRetry = false;
  }
  if (rotateRoute) failureDecision.canRetry = true;
  if (retryWithRepairedHistory || fallbackTokens) {
    failureDecision.canRetry = true;
  }
  failureDecision.canRetry = limitEmptyResponseRetry({
    providerCode: providerErrorCode,
    failure,
    allowed: failureDecision.canRetry,
    request: input.request,
    retryState,
    attempt: state.attempt,
    maxAttempts: input.retry.maxAttempts,
  });

  logStreamFailureDiagnostics({
    attempt: state.attempt,
    canRetry: failureDecision.canRetry,
    diagnostics: state.diagnostics,
    durationMs: completedAt - state.startedAt,
    emittedError: state.emittedError,
    emittedEvent: state.emittedEvent,
    emittedRetryBoundaryEvent: state.emittedRetryBoundaryEvent,
    error,
    failure,
    logger: input.logger,
    statusContext: state.statusContext,
  });
  state.primaryFailureError = error;
  await publishModelStatus(
    {
      ...state.statusContext,
      attempt: state.attempt,
      durationMs: completedAt - state.startedAt,
      message: failure.message,
      reason: failure.reason,
      requestHeaderCount: state.requestHeaderCount,
      requestHeaders: state.requestHeaders,
      responseHeaderCount: Object.keys(responseHeaders).length,
      responseHeaders,
      retryable: failureDecision.canRetry,
      statusCode: failure.statusCode,
      streamOutputCommitted: state.streamOutputCommitted,
      ...modelFailureStatusFields(error, failure, errorPhase),
      timestamp: new Date(completedAt).toISOString(),
      type: "model_request_failed",
    },
    {
      ...statusPublishOptions(input, admission),
      failureError: unwrapRetryError(error),
    },
  );
  state.terminalStatusPublished = true;

  if (retryWithRepairedHistory || fallbackTokens) {
    await publishRetryScheduledStatus(
      input,
      state.statusContext,
      state.attempt,
      0,
      fallbackTokens
        ? { ...failure, message: "Retrying with the provider output token limit." }
        : { ...failure, retryReason: ModelRetryReason.ReasoningSignatureRepair },
      state.requestHeaders,
      responseHeaders,
      admission,
      closeAttemptBeforeRetryYield,
    );
    return false;
  }

  if (!failureDecision.canRetry) {
    logRetryDelayDecision({
      attempt: state.attempt,
      canRetry: false,
      failure,
      logger: input.logger,
      responseHeaders,
      statusContext: state.statusContext,
    });
    throw toAdapterError(error, failure, state.statusContext, state.attempt, {
      ...failureDecision.context,
      errorPhase,
      ...(reasoningFailure ? { reasoningFailure } : speedFailure ? { speedFailure } : {}),
    });
  }

  const delayMs = rotateRoute
    ? 0
    : calculateRetryDelay(input.retry, state.retryBudgetAttempt, failure.retryAfterMs);
  logRetryDelayDecision({
    attempt: state.attempt,
    canRetry: failureDecision.canRetry,
    delayMs,
    failure,
    logger: input.logger,
    responseHeaders,
    statusContext: state.statusContext,
  });

  await publishRetryScheduledStatus(
    input,
    state.statusContext,
    state.attempt,
    delayMs,
    failure,
    state.requestHeaders,
    responseHeaders,
    admission,
    closeAttemptBeforeRetryYield,
  );
  try {
    await sleep(delayMs, input.request.abortSignal);
  } catch (sleepError) {
    const sleepFailure = classifyModelFailure(sleepError, input.request.abortSignal);
    await publishModelStatus(
      {
        ...state.statusContext,
        attempt: state.attempt,
        durationMs: Date.now() - state.startedAt,
        message: sleepFailure.message,
        reason: sleepFailure.reason,
        requestHeaderCount: state.requestHeaderCount,
        requestHeaders: state.requestHeaders,
        retryable: false,
        statusCode: sleepFailure.statusCode,
        streamOutputCommitted: state.streamOutputCommitted,
        ...modelFailureStatusFields(sleepError, sleepFailure, "connect"),
        timestamp: new Date().toISOString(),
        type: "model_request_failed",
      },
      {
        // 退避期间票据已归还：这次取消不属于任何一次尝试，不转投票据。
        ...statusPublishOptions(input),
        failureError: unwrapRetryError(sleepError),
      },
    );
    state.terminalStatusPublished = true;
    throw toAdapterError(sleepError, sleepFailure, state.statusContext, state.attempt, {
      errorPhase: "connect",
    });
  }
  // policy 可在 backoff 或下一次 admission/header/status 等待期间被 UI 武装；
  // 保留本次失败，在下一次物理 provider 调用前再做最后一次无 await 判定。
  const finalRetryYieldGate = createDeferredRetryYieldGate(
    {
      attempt: state.attempt,
      canRetry: failureDecision.canRetry,
      consumedRetryAttempts: state.retryBudgetAttempt,
      failure,
      logger: input.logger,
      request: input.request,
      resolved: state.resolved,
    },
    toAdapterError(error, failure, state.statusContext, state.attempt, {
      ...failureDecision.context,
      errorPhase,
      retryYieldedToFailover: true,
    }),
  );
  if (await finalRetryYieldGate.shouldYield()) {
    throw finalRetryYieldGate.adapterError;
  }
  retryState.pendingRetryYield = finalRetryYieldGate;
  return false;
}
