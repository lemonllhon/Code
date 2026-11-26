import { ModelRetryBudget, type ModelSpeedFallback } from "@lcode/contracts";
import { inspectProviderFailure } from "./failure-classifier.js";
import { getHttpResponseStatus, unwrapRetryError } from "./failure-inspection.js";
import { isFastModelSpeed } from "./model-speed-observation.js";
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
  const message =
    inspectProviderFailure(failure).providerErrorMessage ??
    (failure instanceof Error ? failure.message : "");
  // 只恢复已发出的快速字段被 HTTP 参数校验拒绝的请求。通用 400、额度和权益错误无降档证据。
  const rejection =
    field === "service_tier"
      ? /\bservice_tier\b["'`]?\s+(?:must be (?:set to )?["'`]?default\b|(?:is )?(?:not supported|unsupported)\b)|\bunsupported parameter:\s*["'`]?service_tier\b/iu
      : /\b(?:speed|fast mode)\b["'`]?\s+(?:must be (?:set to )?["'`]?(?:standard|default)\b|(?:is )?(?:not supported|unsupported)\b)|\bunsupported parameter:\s*["'`]?speed\b/iu;
  return rejection.test(message)
    ? { from: request.selectedSpeed, to: request.defaultSpeed }
    : undefined;
}
