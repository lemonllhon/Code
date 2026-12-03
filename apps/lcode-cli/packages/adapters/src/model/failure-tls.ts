const MODEL_TLS_VALIDATION_ERROR_CODE = "MODEL_TLS_VALIDATION_FAILED";
const TRANSIENT_TLS_TRANSPORT_CODES = new Set([
  "ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC",
  "ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC",
  "ERR_SSL_BAD_RECORD_MAC",
  "ERR_SSL_UNEXPECTED_EOF_WHILE_READING",
]);
const TRANSIENT_TLS_TRANSPORT_PATTERNS = [
  "SSLV3_ALERT_BAD_RECORD_MAC",
  "DECRYPTION_FAILED_OR_BAD_RECORD_MAC",
  "BAD_RECORD_MAC",
  "SSL alert number 20",
  "UNEXPECTED_EOF_WHILE_READING",
  "Client network socket disconnected before secure TLS connection was established",
];

class ModelTlsValidationError extends Error {
  readonly code = MODEL_TLS_VALIDATION_ERROR_CODE;

  constructor(cause: unknown) {
    super("TLS validation failed for the provider request.", { cause });
    this.name = "ModelTlsValidationError";
  }
}

export function normalizeModelTlsFailure(error: unknown): unknown {
  if (error instanceof ModelTlsValidationError || !hasTlsFailureCode(error)) {
    return error;
  }

  // AI SDK adapter 可能只转发外层错误，丢失 Node TLS cause.code；
  // 在 provider fetch 边界先提升为稳定错误码，后续分类不再依赖运行时英文文案。
  return new ModelTlsValidationError(error);
}

export function isTlsFailure(code?: string): boolean {
  const normalized = code?.toUpperCase();
  return Boolean(
    /(?:^|_)(?:CERT|CERTIFICATE|TLS)(?:_|$)/u.test(normalized ?? "") ||
    normalized === MODEL_TLS_VALIDATION_ERROR_CODE ||
    normalized === "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  );
}

export function isTransientTlsTransportFailure(error: unknown): boolean {
  // 证书信任/校验失败绝不归为可重试传输抖动。
  if (hasTlsFailureCode(error)) {
    return false;
  }
  const seen = new WeakSet<object>();
  let current: unknown = error;
  while (current !== null && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const record = current as Record<string, unknown>;
    const summaryError = readSummaryErrorRecord(record.responseBodySummary);
    for (const rawCode of [record.code, record.providerCode, summaryError?.code]) {
      const code = typeof rawCode === "string" ? rawCode.toUpperCase() : undefined;
      if (code && TRANSIENT_TLS_TRANSPORT_CODES.has(code)) {
        return true;
      }
    }
    const name = typeof record.name === "string" ? record.name : undefined;
    if (name !== "SyntaxError") {
      // 根因：AI SDK / SSE 路径会把底层 BoringSSL BAD_RECORD_MAC 包装成 ProviderBusinessError，
      // 真实文本可能落在 providerMessage 或 responseBodySummary.error.message。
      for (const rawMessage of [record.message, record.providerMessage, summaryError?.message]) {
        const message = typeof rawMessage === "string" ? rawMessage : undefined;
        if (
          message &&
          TRANSIENT_TLS_TRANSPORT_PATTERNS.some((pattern) => message.includes(pattern))
        ) {
          return true;
        }
      }
    }
    current = record.cause;
  }
  return false;
}

function hasTlsFailureCode(error: unknown, seen = new WeakSet<object>()): boolean {
  if (error === null || typeof error !== "object" || seen.has(error)) {
    return false;
  }
  seen.add(error);

  const record = error as Record<string, unknown>;
  const summaryError = readSummaryErrorRecord(record.responseBodySummary);
  for (const rawCode of [record.code, record.providerCode, summaryError?.code]) {
    if (isTlsFailure(typeof rawCode === "string" ? rawCode : undefined)) {
      return true;
    }
  }

  return hasTlsFailureCode(record.cause, seen);
}

function readSummaryErrorRecord(summary: unknown): Record<string, unknown> | undefined {
  if (summary === null || typeof summary !== "object") {
    return undefined;
  }
  const nested = (summary as Record<string, unknown>).error;
  return nested !== null && typeof nested === "object"
    ? (nested as Record<string, unknown>)
    : undefined;
}
