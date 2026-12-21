import { ModelFailureReason, type SpeedFailureAttribution } from "@lcode/contracts";
import {
  findProviderBusinessError,
  inspectProviderFailure,
  type ClassifiedModelFailure,
} from "./failure-classifier.js";
import {
  asRecord,
  getApiCallErrorData,
  getHttpResponseStatus,
  unwrapRetryError,
} from "./failure-inspection.js";
import { isFastModelSpeed, isStandardModelSpeed } from "./model-speed-observation.js";
import { isUncertainDeliveryCode } from "./provider-request-rejection.js";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";

function isFastSpeedParameterRejection(resolved: ResolvedAiSdkModel, error: unknown): boolean {
  const field = resolved.providerKind === "anthropic" ? "speed" : "service_tier";
  const failure = unwrapRetryError(error);
  const status = getHttpResponseStatus(failure);
  if (status !== 400 && status !== 422) return false;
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
    return true;
  // 上游明确指向其他字段时，不归因为速度参数拒绝。
  if (param != null && param !== field) return false;
  const message =
    inspectProviderFailure(failure).providerErrorMessage ??
    (failure instanceof Error ? failure.message : "");
  const rejection =
    field === "service_tier"
      ? /\bservice_tier\b["'`]?\s+(?:must be (?:set to )?["'`]?default\b|(?:is )?(?:not supported|unsupported)\b)|\b(?:unsupported|unknown|unrecognized) parameter:\s*["'`]?service_tier\b/iu
      : /\b(?:speed|fast mode)\b["'`]?\s+(?:must be (?:set to )?["'`]?(?:standard|default)\b|(?:is )?(?:not supported|unsupported)\b)|\b(?:unsupported|unknown|unrecognized) parameter:\s*["'`]?speed\b/iu;
  return rejection.test(message);
}

/**
 * 不主动降档：当物理请求实际以高速档位发出且终态失败时，仅产出只读归因事实供 UI 提示用户手动切回默认档。
 */
export function speedFailureAttributionForAttempt(
  request: AiSdkModelTextRequest,
  resolved: ResolvedAiSdkModel,
  error: unknown,
  failure: Pick<ClassifiedModelFailure, "reason">,
): SpeedFailureAttribution | undefined {
  if (
    !request.selectedSpeed ||
    !request.defaultSpeed ||
    request.selectedSpeed === request.defaultSpeed ||
    !isFastModelSpeed(request.selectedSpeed) ||
    !isStandardModelSpeed(request.defaultSpeed) ||
    request.abortSignal?.aborted
  )
    return undefined;
  const field = resolved.providerKind === "anthropic" ? "speed" : "service_tier";
  const sent = resolved.rawRequestBodyCapture?.body?.[field];
  if (typeof sent !== "string" || !isFastModelSpeed(sent)) return undefined;

  // 切换档位无法确认原任务是否已执行，通用中断提示还会遮住核实结果的警告。
  if (isUncertainDeliveryCode(inspectProviderFailure(error).providerErrorCode)) return undefined;

  if (
    failure.reason === ModelFailureReason.Cancelled ||
    failure.reason === ModelFailureReason.AuthFailed ||
    failure.reason === ModelFailureReason.ProviderNotConfigured ||
    failure.reason === ModelFailureReason.ContextExceeded
  )
    return undefined;

  const requestedSpeed = request.selectedSpeed as SpeedFailureAttribution["requestedSpeed"];
  const suggestedSpeed = request.defaultSpeed as SpeedFailureAttribution["suggestedSpeed"];
  if (isFastSpeedParameterRejection(resolved, error)) {
    return { requestedSpeed, suggestedSpeed, cause: "rejected" };
  }
  // 其他与速度无关的 HTTP 400/422 参数校验错误不误导为高速档问题。
  if (failure.reason === ModelFailureReason.InvalidRequest) return undefined;
  return { requestedSpeed, suggestedSpeed, cause: "interrupted" };
}
