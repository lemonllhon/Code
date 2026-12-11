import { ModelRetryBudget, type ModelSpeedFallback } from "@lcode/contracts";
import { findProviderBusinessError, inspectProviderFailure } from "./failure-classifier.js";
import {
  asRecord,
  getApiCallErrorData,
  getHttpResponseStatus,
  unwrapRetryError,
} from "./failure-inspection.js";
import { isFastModelSpeed } from "./model-speed-observation.js";
import type { ModelRunnerInput, ModelRunnerRetryState } from "./runner-request-state.js";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";

export function speedFallbackForAttempt(
  request: AiSdkModelTextRequest,
  resolved: ResolvedAiSdkModel,
  error: unknown,
): ModelSpeedFallback | undefined {
  if (
    !request.selectedSpeed ||
    !request.defaultSpeed ||
    request.selectedSpeed === request.defaultSpeed ||
    request.modelRetryBudget === ModelRetryBudget.SingleAttempt ||
    request.abortSignal?.aborted
  )
    return undefined;
  const field = resolved.providerKind === "anthropic" ? "speed" : "service_tier";
  const sent = resolved.rawRequestBodyCapture?.body?.[field];
  if (typeof sent !== "string" || !isFastModelSpeed(sent)) return undefined;
  const failure = unwrapRetryError(error);
  const status = getHttpResponseStatus(failure);
  if (status !== 400 && status !== 422) return undefined;
  const business = findProviderBusinessError(failure);
  const details = asRecord(asRecord(getApiCallErrorData(failure)).error);
  const summary = asRecord(asRecord(business?.responseBodySummary).error);
  const param = details.param ?? summary.param;
  const code = details.code ?? business?.providerCode;
  if (
    param === field &&
    (code === "unsupported_value" ||
      code === "unsupported_parameter" ||
      code === "unknown_parameter")
  )
    return { from: request.selectedSpeed, to: request.defaultSpeed };
  // 上游明确指向其他字段时，无需根据文案猜测速度参数。
  if (param != null && param !== field) return undefined;
  const message =
    inspectProviderFailure(failure).providerErrorMessage ??
    (failure instanceof Error ? failure.message : "");
  // 只恢复已发出的快速字段被 HTTP 参数校验拒绝的请求。通用 400、额度和权益错误无降档证据。
  const rejection =
    field === "service_tier"
      ? /\bservice_tier\b["'`]?\s+(?:must be (?:set to )?["'`]?default\b|(?:is )?(?:not supported|unsupported)\b)|\b(?:unsupported|unknown|unrecognized) parameter:\s*["'`]?service_tier\b/iu
      : /\b(?:speed|fast mode)\b["'`]?\s+(?:must be (?:set to )?["'`]?(?:standard|default)\b|(?:is )?(?:not supported|unsupported)\b)|\b(?:unsupported|unknown|unrecognized) parameter:\s*["'`]?speed\b/iu;
  return rejection.test(message)
    ? { from: request.selectedSpeed, to: request.defaultSpeed }
    : undefined;
}

export function completedSpeedFallback(
  { request }: Pick<ModelRunnerInput, "request">,
  { fallbackSpeed }: Pick<ModelRunnerRetryState, "fallbackSpeed">,
  finishReason: string | undefined,
): ModelSpeedFallback | undefined {
  // 重试排期和收到流首帧都不能证明默认档可用，必须等正常的模型完成事件。
  if (
    !request.selectedSpeed ||
    !fallbackSpeed ||
    request.abortSignal?.aborted ||
    (finishReason !== "stop" && finishReason !== "length" && finishReason !== "tool-calls")
  )
    return undefined;
  return { from: request.selectedSpeed, to: fallbackSpeed };
}
