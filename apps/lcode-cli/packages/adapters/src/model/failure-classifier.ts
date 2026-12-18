import {
  ModelErrorCode,
  ModelFailureReason as ModelFailureReasonValue,
  ModelRetryReason as ModelRetryReasonValue,
  readModelFailureDisposition,
} from "@lcode/contracts";
import { CONCURRENCY_LIMIT_COOLDOWN_MS, isConcurrencyLimitResponse } from "@lcode/provider";
import { PROVIDER_API_RELAY_UNAVAILABLE } from "@lcode/shared";
import {
  getApiCallResponseBody,
  getErrorCode,
  getResponseHeaders,
  getStatusCode,
  isAbortFailure,
  isContextExceededFailure,
  isNetworkFailure,
  isPrematureTransportClose,
  isProviderMarkedRetryable,
  isProxyFailure,
  isTimeoutFailure,
  isTransportConnectionFailure,
  parseRetryAfterMs,
  unwrapRetryError,
} from "./failure-inspection.js";
import { classifyRoutingFailure } from "./failure-routing.js";
import { readMappedAiSdkProviderBusinessError } from "./failure-ai-sdk-provider-error.js";
import { readStructuredApiCallFailureDetails } from "./failure-api-call-details.js";
import { isTlsFailure, isTransientTlsTransportFailure } from "./failure-tls.js";
import { isModelStreamIdleTimeoutError } from "./stream-idle-timeout.js";

import type { ClassifiedModelFailure } from "./failure-types.js";
import {
  classifyProviderBusinessFailure,
  classifyProviderBusinessFailureFromApiCallBody,
  findProviderBusinessError,
} from "./failure-provider-business.js";

export type { ClassifiedModelFailure } from "./failure-types.js";
export { findProviderBusinessError, inspectProviderFailure } from "./failure-provider-business.js";

export function classifyModelFailure(
  error: unknown,
  abortSignal?: AbortSignal,
): ClassifiedModelFailure {
  const unwrapped = unwrapRetryError(error);
  const statusCode = getStatusCode(unwrapped);
  const code = getErrorCode(unwrapped);
  const headers = getResponseHeaders(unwrapped);
  const retryAfterMs = parseRetryAfterMs(headers, unwrapped);

  const routing = classifyRoutingFailure(unwrapped, code, headers, statusCode);
  if (routing) return routing;

  if (code === ModelErrorCode.InvalidModelResponse) {
    return {
      retryBudgetExhausted: readModelFailureDisposition(unwrapped) === "exhausted",
      code: ModelErrorCode.InvalidModelResponse,
      message:
        unwrapped instanceof Error ? unwrapped.message : "Model returned an invalid response.",
      reason: ModelFailureReasonValue.InvalidRequest,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (code === ModelErrorCode.InvalidModelRequest) {
    return {
      code: ModelErrorCode.InvalidModelRequest,
      message:
        unwrapped instanceof Error ? unwrapped.message : "Model request configuration is invalid.",
      reason: ModelFailureReasonValue.InvalidRequest,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  // owner 关闭发出的类型化取消可能没有 caller signal；不能降为未知错误并无限重试。
  if (code === ModelErrorCode.ModelRequestCancelled || isAbortFailure(unwrapped, abortSignal)) {
    return {
      code: ModelErrorCode.ModelRequestCancelled,
      message: "Model request was cancelled.",
      reason: ModelFailureReasonValue.Cancelled,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (code === PROVIDER_API_RELAY_UNAVAILABLE) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "Desktop model connection unavailable.",
      reason: ModelFailureReasonValue.NetworkError,
      retryReason: ModelRetryReasonValue.DesktopApiEgressUnavailable,
      retryable: true,
    };
  }

  if (isModelStreamIdleTimeoutError(unwrapped)) {
    return {
      code: ModelErrorCode.ModelRequestTimeout,
      message: unwrapped.message,
      reason: ModelFailureReasonValue.StreamIdleTimeout,
      retryReason: ModelRetryReasonValue.StreamIdleTimeout,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  // Codex 套餐额度可恢复；Host 的专用事实必须先于通用 API insufficient_quota 的终止分类。
  const creditStatus = statusCode ?? findProviderBusinessError(unwrapped)?.responseStatus;
  if (creditStatus === 402 && new Headers(headers).get("x-lcode-credit-exhausted") === "codex") {
    return {
      code: ModelErrorCode.ModelRateLimited,
      message: "Codex account credits are temporarily unavailable.",
      reason: ModelFailureReasonValue.RateLimited,
      retryReason: ModelRetryReasonValue.RateLimited,
      retryable: true,
      // 先重新规划其他账号，全部冷却时再由原 Runner 按 route-cooling 等待。
      retryAfterMs: 0,
      statusCode: creditStatus,
    };
  }

  // fetch 层提前抛出的 ProviderBusinessError 不走 APICallError，
  // retry-after 必须在业务错误归一化时继续传下去。
  const providerBusinessFailure = classifyProviderBusinessFailure(
    findProviderBusinessError(unwrapped) ?? unwrapped,
    statusCode,
    retryAfterMs,
  );
  if (providerBusinessFailure) {
    return providerBusinessFailure;
  }

  // AI SDK 的请求错误保留在 APICallError.data.error，流式 SSE 错误则直接提供
  // 已解析的 error 对象；这里统一消费这两种 AI SDK 输出，不新增 provider 原始响应旁路。
  const aiSdkErrorFailure = classifyProviderBusinessFailure(
    readMappedAiSdkProviderBusinessError(unwrapped),
    statusCode,
    retryAfterMs,
  );
  if (aiSdkErrorFailure) {
    return aiSdkErrorFailure;
  }

  // AI SDK 有时把 403 JSON（如 3007）包成 APICallError，不走 ProviderBusinessError；
  // 若在通用 403 鉴权分支之前不解析 responseBody，会误显示 “Provider authentication failed.”。
  const apiCallBodyFailure = classifyProviderBusinessFailureFromApiCallBody(
    unwrapped,
    statusCode,
    retryAfterMs,
  );
  if (apiCallBodyFailure) {
    return apiCallBodyFailure;
  }

  if (isTimeoutFailure(unwrapped, code, statusCode)) {
    return {
      code: ModelErrorCode.ModelRequestTimeout,
      message: "Model request timed out.",
      reason: ModelFailureReasonValue.Timeout,
      retryReason: ModelRetryReasonValue.Timeout,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 429) {
    return {
      code: ModelErrorCode.ModelRateLimited,
      message: "Provider rate limited the model request.",
      reason: ModelFailureReasonValue.RateLimited,
      retryReason: ModelRetryReasonValue.RateLimited,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 529) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "Provider is overloaded.",
      reason: ModelFailureReasonValue.ProviderOverloaded,
      retryReason: ModelRetryReasonValue.ProviderOverloaded,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    // 原因：Kimi Code 等上游在并发请求打满时返回 HTTP 403 access_terminated_error，属于瞬态并发限流而非鉴权失效。
    const errorMessage = unwrapped instanceof Error ? unwrapped.message : "";
    const rawResponseBody =
      unwrapped && typeof unwrapped === "object" && "responseBody" in unwrapped
        ? (unwrapped as { responseBody?: unknown }).responseBody
        : undefined;
    if (
      statusCode === 403 &&
      (isConcurrencyLimitResponse(403, getApiCallResponseBody(unwrapped)) ||
        isConcurrencyLimitResponse(403, rawResponseBody) ||
        isConcurrencyLimitResponse(403, errorMessage))
    ) {
      return {
        code: ModelErrorCode.ModelRateLimited,
        message: "Provider concurrent request limit reached; retry after in-flight requests complete.",
        reason: ModelFailureReasonValue.RateLimited,
        retryReason: ModelRetryReasonValue.RateLimited,
        retryable: true,
        retryAfterMs: retryAfterMs ?? CONCURRENCY_LIMIT_COOLDOWN_MS,
        statusCode,
      };
    }
    return {
      code: ModelErrorCode.ProviderNotConfigured,
      message: "Provider authentication failed.",
      reason: ModelFailureReasonValue.AuthFailed,
      retryReason: ModelRetryReasonValue.AuthRefresh,
      retryable: false,
      statusCode,
    };
  }

  if (statusCode === 400 || statusCode === 422) {
    const contextExceeded = isContextExceededFailure(unwrapped);
    // 原因：非 OpenAI 协议（如 Anthropic Messages）的 400/422 JSON 错误不经过 ProviderBusinessError，
    // 直接回退通用文案会抹除上游真实拒绝原因。修复依据：优先采用脱敏后的结构化 JSON 错误消息。
    const structuredMessage = contextExceeded
      ? undefined
      : readStructuredApiCallFailureDetails(unwrapped)?.providerErrorMessage;
    return {
      code: contextExceeded
        ? ModelErrorCode.ModelContextExceeded
        : ModelErrorCode.InvalidModelRequest,
      message: contextExceeded
        ? "Model request exceeded the provider context window."
        : (structuredMessage ?? "Provider rejected the model request."),
      reason: contextExceeded
        ? ModelFailureReasonValue.ContextExceeded
        : ModelFailureReasonValue.InvalidRequest,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (isContextExceededFailure(unwrapped)) {
    return {
      code: ModelErrorCode.ModelContextExceeded,
      message: "Model request exceeded the provider context window.",
      reason: ModelFailureReasonValue.ContextExceeded,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (statusCode !== undefined && statusCode >= 500) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "Provider returned a server error.",
      reason: ModelFailureReasonValue.ServerError,
      retryReason: ModelRetryReasonValue.ServerError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  if (isTlsFailure(code)) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "TLS validation failed for the provider request.",
      reason: ModelFailureReasonValue.TlsError,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: false,
      statusCode,
    };
  }

  if (isProxyFailure(code)) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "Proxy connection failed for the provider request.",
      reason: ModelFailureReasonValue.ProxyError,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  // 根因：BoringSSL/OpenSSL 在复用连接或网络波动时抛出的 SSLV3_ALERT_BAD_RECORD_MAC（SSL alert 20）
  // 等瞬态 TLS 记录传输故障不属于证书校验失败，此前未命中网络分类而落入 unknown/retryable=false，
  // 导致长任务零重试中断。修复依据：在无 HTTP 状态码且排除证书失败时，将瞬态 TLS 传输异常归为可重试网络错误。
  if (
    isNetworkFailure(code) ||
    isPrematureTransportClose(unwrapped) ||
    isTransportConnectionFailure(unwrapped, statusCode) ||
    (statusCode === undefined && isTransientTlsTransportFailure(unwrapped))
  ) {
    return {
      code: ModelErrorCode.ModelRequestFailed,
      message: "Network connection failed for the provider request.",
      reason: ModelFailureReasonValue.NetworkError,
      retryReason: ModelRetryReasonValue.NetworkError,
      retryable: true,
      retryAfterMs,
      statusCode,
    };
  }

  const retryable = isProviderMarkedRetryable(unwrapped);
  return {
    code: ModelErrorCode.ModelRequestFailed,
    message: retryable
      ? "Provider marked the model request as retryable."
      : "Model request failed.",
    reason: retryable ? ModelFailureReasonValue.ServerError : ModelFailureReasonValue.Unknown,
    retryReason: retryable ? ModelRetryReasonValue.ServerError : ModelRetryReasonValue.NetworkError,
    retryable,
    retryAfterMs,
    statusCode,
  };
}

export function isRetryableFailure(failure: ClassifiedModelFailure): boolean {
  return failure.retryable && failure.reason !== ModelFailureReasonValue.Cancelled;
}

const GENERIC_OVERFLOW_400_RE = /inference request is invalid/iu;

/**
 * R07: 后验通用 400 超窗重分类（绝不前置拒发）。
 * 仅当厂商已返回通用 400（不含具体参数字段报错）且保守下界估算已达到模型上下文窗口时重标为 ContextExceeded。
 */
export function reclassifyGenericContextOverflow400(
  failure: ClassifiedModelFailure,
  input: { estimatedConservativeTokens: number; contextWindow: number; error: unknown },
): ClassifiedModelFailure {
  if (
    failure.reason !== ModelFailureReasonValue.InvalidRequest ||
    failure.statusCode !== 400 ||
    !(input.contextWindow > 0) ||
    input.estimatedConservativeTokens < input.contextWindow
  ) {
    return failure;
  }
  const unwrapped = unwrapRetryError(input.error);
  const body = getApiCallResponseBody(unwrapped);
  const raw =
    typeof body === "string"
      ? body
      : body && typeof body === "object"
        ? JSON.stringify(body)
        : unwrapped instanceof Error
          ? unwrapped.message
          : "";
  if (!GENERIC_OVERFLOW_400_RE.test(raw)) return failure;
  return {
    ...failure,
    code: ModelErrorCode.ModelContextExceeded,
    message: "Model request exceeded the provider context window.",
    reason: ModelFailureReasonValue.ContextExceeded,
  };
}
