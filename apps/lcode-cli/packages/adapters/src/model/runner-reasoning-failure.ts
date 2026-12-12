import {
  reasoningFailureAttributionSchema,
  type ReasoningFailureAttribution,
} from "@lcode/shared/lcode-protocol-v4";
import { findProviderBusinessError, inspectProviderFailure } from "./failure-classifier.js";
import {
  asRecord,
  getApiCallErrorData,
  getHttpResponseStatus,
  unwrapRetryError,
} from "./failure-inspection.js";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";

export function reasoningFailureForAttempt(
  request: AiSdkModelTextRequest,
  resolved: ResolvedAiSdkModel,
  error: unknown,
): ReasoningFailureAttribution | undefined {
  const requestedLevel = request.modelCall?.reasoning?.requestedLevel;
  const body = resolved.rawRequestBodyCapture?.body;
  if (!requestedLevel || !body || request.abortSignal?.aborted) return;
  const failure = unwrapRetryError(error);
  const status = getHttpResponseStatus(failure);
  if (status !== 400 && status !== 422) return;
  const business = findProviderBusinessError(failure);
  const detail = asRecord(asRecord(getApiCallErrorData(failure)).error);
  const summary = asRecord(asRecord(business?.responseBodySummary).error);
  const param = detail.param ?? summary.param;
  const code = detail.code ?? business?.providerCode;
  const message =
    inspectProviderFailure(failure).providerErrorMessage ??
    (failure instanceof Error ? failure.message : "");
  const rejected =
    /\b(?:unsupported|unknown parameter|unrecognized parameter|not (?:supported|allowed)|does not support|invalid (?:value|enum)|must be one of|supported values)\b|不支持|无效的值/iu.test(
      message,
    );
  const explicitCode =
    code === "unsupported_value" ||
    code === "unsupported_parameter" ||
    code === "unknown_parameter" ||
    code === "invalid_enum_value";
  // SDK 可能只保留错误文案。显式 param 优先，并核对本次真正发出的字段，避免误判其他参数或历史签名错误。
  for (const field of reasoningFailureAttributionSchema.shape.field.options) {
    const [root, leaf] = field.split(".");
    const sent = leaf ? asRecord(body[root!])[leaf] : body[root!];
    if (sent == null) continue;
    if (param != null) {
      if (param !== field || (!explicitCode && !rejected)) continue;
    } else if (!rejected || !message.includes(field)) continue;
    const result = reasoningFailureAttributionSchema.safeParse({ requestedLevel, field });
    if (result.success) return result.data;
  }
}
