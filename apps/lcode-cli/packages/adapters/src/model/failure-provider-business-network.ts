import {
  isNetworkFailure,
  isPrematureTransportClose,
  isTimeoutFailure,
} from "./failure-inspection.js";
import { isTransientTlsTransportFailure } from "./failure-tls.js";
import type { ProviderBusinessError } from "./model-execution.js";

// 部分 OpenAI-compatible provider 会把可恢复的上游网络故障包装成业务码。
const PROVIDER_NETWORK_BUSINESS_CODES = new Set(["1234"]);
export const UPSTREAM_HTTP2_STREAM_ERROR = "upstream_http2_stream_error";
const PROVIDER_TIMEOUT_BUSINESS_CODES = new Set([
  "timeout_error",
  "request_timeout",
  "stream_timeout",
]);
const UNSUPPORTED_MODEL_BUSINESS_CODES = new Set([
  "model_not_supported",
  "model_not_found",
  "unsupported_model",
]);

export function isRetryableProviderBusinessNetworkFailure(
  error: ProviderBusinessError,
  providerCode: string | undefined,
  statusCode?: number,
): boolean {
  if (providerCode) {
    // AI SDK 的 SSE error chunk 会把底层 ECONNRESET 包进 ProviderBusinessError.providerCode。
    // 这本质仍是传输层断连，必须沿用网络错误重试语义，而不是落成 unknown。
    if (isNetworkFailure(providerCode)) {
      return true;
    }
    if (PROVIDER_NETWORK_BUSINESS_CODES.has(providerCode)) {
      return true;
    }

    const normalizedCode = providerCode.toLowerCase();
    if (normalizedCode === "network_error" || normalizedCode === "network_error_retryable") {
      return true;
    }
  }

  const effectiveStatusCode = statusCode ?? error.statusCode ?? error.responseStatus;
  // 根因：SSE / AI SDK 包装后的瞬态 TLS 记录损坏（如 SSLV3_ALERT_BAD_RECORD_MAC）会提前进入
  // classifyProviderBusinessFailure 并落到 unknown(retryable=false)，绕过 failure-classifier
  // 末端的瞬态 TLS 判定。仅在无状态码或 HTTP 200 SSE 边界时识别为可重试网络错误，排除 4xx 业务拒收。
  if (
    (effectiveStatusCode === undefined || effectiveStatusCode === 200) &&
    // 正常 SSE 包装掩盖了供应商报告的 HTTP/2 断流、瞬态 TLS 异常或对端断连；排除 4xx 业务拒收。
    (providerCode === UPSTREAM_HTTP2_STREAM_ERROR ||
      isTransientTlsTransportFailure(error) ||
      isPrematureTransportClose(error))
  ) {
    return true;
  }

  // 驱动也会用 HTTP 500 包装同一断流；不能把普通服务端错误或未确认的工具回执一并放行。
  if (effectiveStatusCode === 500 && providerCode === "server_error" && isPrematureTransportClose(error)) {
    return true;
  }
  return isProviderBusinessInternalNetworkFailure(error);
}

export function isRetryableProviderBusinessTimeoutFailure(
  error: ProviderBusinessError,
  providerCode: string | undefined,
  statusCode?: number,
): boolean {
  const effectiveStatusCode = statusCode ?? error.statusCode ?? error.responseStatus;
  if (
    providerCode &&
    PROVIDER_TIMEOUT_BUSINESS_CODES.has(providerCode.toLowerCase()) &&
    (effectiveStatusCode === undefined ||
      effectiveStatusCode === 200 ||
      effectiveStatusCode === 408 ||
      effectiveStatusCode >= 500)
  ) {
    return true;
  }
  // AI SDK/SSE error chunk 可能把底层 headers/body timeout 包进 ProviderBusinessError.providerCode。
  // 这类错误没有真正的 provider 业务语义，必须保留普通 timeout 的可重试语义。
  return isTimeoutFailure(error, providerCode, effectiveStatusCode);
}

/**
 * 原因：部分网关/上游会将“当前账号不支持该模型”包装为 HTTP 500 或无状态 SSE server_error，
 * 导致 CLI 连续退避重试并触发共享路由 route-cooling。
 * 修复依据：识别结构化模型不支持错误码及明确的模型不支持拒收文案，供分类器快速失败并归一为 400。
 */
export function isUnsupportedModelProviderFailure(
  error: ProviderBusinessError,
  providerCode: string | undefined,
): boolean {
  if (providerCode && UNSUPPORTED_MODEL_BUSINESS_CODES.has(providerCode.toLowerCase())) {
    return true;
  }
  const normalizedMessage =
    normalizeProviderMessage(error.providerMessage) ??
    normalizeProviderMessage(error.message) ??
    normalizeProviderMessage(readResponseBodyErrorMessage(error.responseBodySummary));
  if (!normalizedMessage) return false;
  return (
    /\bmodel\b.*\bis not supported\b/.test(normalizedMessage) ||
    /\bmodel is not supported\b/.test(normalizedMessage) ||
    /\bunsupported model\b/.test(normalizedMessage)
  );
}

export function normalizeUnsupportedModelStatusCode(statusCode: number | undefined): number {
  return statusCode !== undefined && statusCode >= 400 && statusCode < 500 ? statusCode : 400;
}

const PROVIDER_INTERNAL_NETWORK_MESSAGES = new Set([
  "500 internal network error",
  "internal network error",
  "internal network failure",
]);

function isProviderBusinessInternalNetworkFailure(error: ProviderBusinessError): boolean {
  if (readResponseBodyErrorType(error.responseBodySummary) !== "api_error") {
    return false;
  }

  const normalizedMessage =
    normalizeProviderMessage(error.providerMessage) ??
    normalizeProviderMessage(error.message) ??
    normalizeProviderMessage(readResponseBodyErrorMessage(error.responseBodySummary));
  return normalizedMessage ? PROVIDER_INTERNAL_NETWORK_MESSAGES.has(normalizedMessage) : false;
}

function readResponseBodyErrorType(summary: unknown): string | undefined {
  return normalizeProviderMessage(asRecord(asRecord(summary).error).type);
}

function readResponseBodyErrorMessage(summary: unknown): string | undefined {
  return stringValue(asRecord(asRecord(summary).error).message);
}

function normalizeProviderMessage(value: unknown): string | undefined {
  const text = stringValue(value)?.trim().toLowerCase();
  return text && text.length > 0 ? text : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
