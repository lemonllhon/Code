import {
  getCurrentModelInvocationContext,
  ModelErrorCode,
  ModelFailureReason as ModelFailureReasonValue,
} from "@lcode/contracts";
import { resolveAnthropicRequestMetadataUserId } from "./anthropic-request-metadata.js";
import { type AttemptAdmission } from "./request-admission.js";
import { RetryYieldBeforeInvocationError } from "./runner-failover-yield.js";
import { sanitizeModelNetworkHeaders } from "./runner-network-headers.js";
import { createStreamTextOptions } from "./runner-options.js";
import { resolveModelForAttempt } from "./runner-runtime-headers.js";
import { publishModelStatus } from "./runner-status.js";
import { beginModelPreparation, invokeObservedModel } from "./local-model-preparation.js";

import { statusPublishOptions } from "./runner-attempt-status.js";
import type { ModelRunnerRetryState } from "./runner-request-state.js";
import type {
  StreamAttemptState,
  StreamDebugOptions,
  StreamRunnerInput,
} from "./runner-stream-state.js";

type AttemptState = Pick<
  StreamAttemptState,
  | "attempt"
  | "startedAt"
  | "attemptAbortController"
  | "attemptRequest"
  | "statusContext"
  | "streamIterator"
  | "options"
  | "result"
  | "requestHeaders"
  | "requestHeaderCount"
  | "resolved"
  | "networkObservation"
  | "finishAdapterPreparation"
>;
type RetryState = Pick<ModelRunnerRetryState, "pendingRetryYield">;

export async function prepareStreamAttempt(
  input: StreamRunnerInput,
  retryState: RetryState,
  state: AttemptState,
  admission: AttemptAdmission,
  debug: StreamDebugOptions,
): Promise<void> {
  state.resolved = await resolveModelForAttempt({
    outsideTicket: (wait, signal) => admission.waitOutsideTicket?.(wait, signal) ?? wait(),
    attempt: state.attempt,
    request: state.attemptRequest,
    resolveModel: input.resolveModel,
    requestId: state.statusContext.requestId,
  });
  state.finishAdapterPreparation = beginModelPreparation(
    state.attemptRequest,
    "adapter_prepare",
    state.statusContext.requestId,
  );
  const isOutputTokenProbe = Boolean(getCurrentModelInvocationContext()?.outputTokenProbe);
  const anthropicMetadataUserId = isOutputTokenProbe
    ? undefined
    : await resolveAnthropicRequestMetadataUserId({
        env: input.env,
        providerKind: state.resolved.providerKind,
        sessionId: state.statusContext.sessionId,
      });
  state.options = createStreamTextOptions({
    anthropicMetadataUserId,
    env: input.env,
    includeModelIO: debug.recordModelIO,
    request: state.attemptRequest,
    resolved: state.resolved,
    statusContext: state.statusContext,
  });
  state.requestHeaders = sanitizeModelNetworkHeaders(state.options.headers);
  state.requestHeaderCount = Object.keys(state.requestHeaders).length;
  await publishModelStatus(
    {
      ...state.statusContext,
      attempt: state.attempt,
      requestHeaderCount: state.requestHeaderCount,
      requestHeaders: state.requestHeaders,
      timestamp: new Date(state.startedAt).toISOString(),
      type: "model_request_started",
    },
    statusPublishOptions(input, admission),
  );
  const finalRetryYieldGate = retryState.pendingRetryYield;
  retryState.pendingRetryYield = undefined;
  if (finalRetryYieldGate && (await finalRetryYieldGate.shouldYield())) {
    admission.release();
    await publishModelStatus(
      {
        ...state.statusContext,
        attempt: state.attempt,
        durationMs: Date.now() - state.startedAt,
        errorCode: ModelErrorCode.ModelRequestCancelled,
        errorPhase: "prepare",
        exceptionType: RetryYieldBeforeInvocationError.name,
        message: "Model retry yielded to execution failover before provider invocation.",
        reason: ModelFailureReasonValue.Cancelled,
        requestHeaderCount: state.requestHeaderCount,
        requestHeaders: state.requestHeaders,
        retryable: false,
        streamOutputCommitted: false,
        timestamp: new Date().toISOString(),
        type: "model_request_failed",
      },
      statusPublishOptions(input, admission),
    );
    throw new RetryYieldBeforeInvocationError(finalRetryYieldGate.adapterError);
  }
  // final gate 等异步准备期间可能收到取消；物理 stream 调用前必须再次检查，
  // 不能把已经 aborted 的 signal 交给 Provider 后寄希望于其自行短路。
  state.attemptAbortController.signal.throwIfAborted();
  // started 生命周期可能触发异步取消/改派；预算只在最终同步调用边界预留。
  input.physicalRequestAccounting?.beforeRequest({
    requestId: state.statusContext.requestId,
    contextWindow: state.resolved.properties.contextWindow,
    maxOutputTokens: state.attemptRequest.maxOutputTokens,
    selectedSpeed: state.attemptRequest.selectedSpeed,
    startedEvent: {
      ...state.statusContext,
      attempt: state.attempt,
      timestamp: new Date().toISOString(),
      type: "model_request_started",
    },
  });
  // 探测和速度回退会处理参数拒绝；由 Runner 记录脱敏事实，避免 SDK 打印原始错误。
  const canRetryAtDefaultSpeed =
    input.request.defaultSpeed !== undefined &&
    input.request.selectedSpeed !== input.request.defaultSpeed;
  const streamResult = invokeObservedModel(state, () =>
    input.runtime.streamText(
      isOutputTokenProbe || canRetryAtDefaultSpeed
        ? { ...state.options!, onError: () => {} }
        : state.options!,
    ),
  );
  state.result = streamResult;
  state.streamIterator = streamResult.fullStream[Symbol.asyncIterator]();
}
