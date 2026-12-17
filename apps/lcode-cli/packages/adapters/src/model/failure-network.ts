const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "EHOSTDOWN",
  "EACCES",
  "EPERM",
  "EADDRNOTAVAIL",
  "EADDRINUSE",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
  "UND_ERR_ABORTED",
]);

const TRANSPORT_ERROR_NAMES = new Set([
  "SocketError",
  "HTTPParserError",
  "ClientClosedError",
  "ClientDestroyedError",
]);

const WRAPPER_ERROR_NAMES = new Set([
  "AI_APICallError",
  "APICallError",
  "AI_RetryError",
  "RetryError",
]);

function asObjectRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : undefined;
}

function markObjectSeen(value: unknown, seen: WeakSet<object>): boolean {
  if (value === null || typeof value !== "object") return true;
  if (seen.has(value)) return true;
  seen.add(value);
  return false;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * 递归穿透 `.cause` 与 `AggregateError.errors` 提取首个非空底层错误码。
 *
 * 原因：Windows 双栈回环（如 `localhost`）或 undici 多地址建连失败会抛出外层 `code` 为空的 `AggregateError`，
 * 旧实现仅沿 `.cause` 单链查找，丢失子错误中的 `EACCES` / `ECONNREFUSED` 及 TLS 证书码。
 */
export function getErrorCodeFromGraph(
  error: unknown,
  seen: WeakSet<object> = new WeakSet<object>(),
): string | undefined {
  if (markObjectSeen(error, seen)) return undefined;
  const record = asObjectRecord(error)!;
  const code = nonEmptyString(record.code);
  if (code) return code;

  if (record.cause && record.cause !== error) {
    const fromCause = getErrorCodeFromGraph(record.cause, seen);
    if (fromCause) return fromCause;
  }

  if (Array.isArray(record.errors)) {
    for (const child of record.errors) {
      const fromChild = getErrorCodeFromGraph(child, seen);
      if (fromChild) return fromChild;
    }
  }
  return undefined;
}

export function isNetworkFailure(code?: string): boolean {
  if (!code) return false;
  const normalized = code.toUpperCase();
  return NETWORK_ERROR_CODES.has(normalized) || normalized.startsWith("HPE_");
}

/**
 * 判断无 HTTP 状态码的异常是否属于建连或响应头到达前的底层传输层失败。
 *
 * 原因：AI SDK 会把 `TypeError("fetch failed", { cause })` 包装为 `APICallError(isRetryable=true)`；
 * 当底层错误为 `EACCES`、`HTTPParserError`、`SocketError` 或无 `.code` 的 `fetch failed` / `terminated` 时，
 * 若不识别为传输错误，会落入 `ServerError`（"Provider marked the model request as retryable."）掩盖真实网络故障。
 */
export function isTransportConnectionFailure(error: unknown, statusCode?: number): boolean {
  if (statusCode !== undefined) return false;
  return hasTransportConnectionSignal(error, new WeakSet<object>());
}

function hasTransportConnectionSignal(error: unknown, seen: WeakSet<object>): boolean {
  if (markObjectSeen(error, seen)) return false;
  const record = asObjectRecord(error)!;
  const code = nonEmptyString(record.code);
  if (isNetworkFailure(code)) return true;

  const name = nonEmptyString(record.name);
  if (name && TRANSPORT_ERROR_NAMES.has(name)) return true;

  const message = nonEmptyString(record.message)?.trim().toLowerCase();
  if (name === "TypeError" && (message === "fetch failed" || message === "terminated")) {
    return true;
  }

  if (record.cause && record.cause !== error && hasTransportConnectionSignal(record.cause, seen)) {
    return true;
  }
  if (Array.isArray(record.errors)) {
    for (const child of record.errors) {
      if (hasTransportConnectionSignal(child, seen)) return true;
    }
  }
  return false;
}

function sanitizeCauseCode(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const upper = raw.trim().toUpperCase();
  return /^[A-Z][A-Z0-9_]{1,47}$/u.test(upper) ? upper : undefined;
}

function sanitizeCauseType(record: Record<string, unknown>): string | undefined {
  const raw =
    nonEmptyString(record.name) ??
    (typeof record.constructor === "function"
      ? nonEmptyString(record.constructor.name)
      : undefined);
  return raw && /^[A-Za-z][A-Za-z0-9_]{1,47}$/u.test(raw) ? raw : undefined;
}

/**
 * 提取仅含低基数枚举标识的底层传输异常诊断（`causeCode` / `causeType`）。
 * 严禁返回 `message`、URL、路径或任何自由文本，确保日志零凭据/PII 泄露。
 */
export function inspectTransportFailureCause(error: unknown): {
  causeCode?: string;
  causeType?: string;
} {
  const seen = new WeakSet<object>();
  let fallbackType: string | undefined;

  const visit = (current: unknown): { causeCode?: string; causeType?: string } | undefined => {
    if (markObjectSeen(current, seen)) return undefined;
    const record = asObjectRecord(current)!;
    const typeName = sanitizeCauseType(record);
    if (typeName && !WRAPPER_ERROR_NAMES.has(typeName) && typeName !== "TypeError") {
      fallbackType = typeName;
    } else if (typeName && !fallbackType && !WRAPPER_ERROR_NAMES.has(typeName)) {
      fallbackType = typeName;
    }

    if (record.cause && record.cause !== current) {
      const nested = visit(record.cause);
      if (nested?.causeCode) return nested;
    }
    if (Array.isArray(record.errors)) {
      for (const child of record.errors) {
        const nested = visit(child);
        if (nested?.causeCode) return nested;
      }
    }

    const causeCode = sanitizeCauseCode(nonEmptyString(record.code));
    if (causeCode) {
      return {
        causeCode,
        ...(typeName ? { causeType: typeName } : {}),
      };
    }
    return undefined;
  };

  const coded = visit(error);
  if (coded) return coded;
  return fallbackType ? { causeType: fallbackType } : {};
}
