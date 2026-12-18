import { ModelFailureReason, type ErrorAttribution } from "@lcode/contracts";

const modelFailureReasons = new Set<string>(Object.values(ModelFailureReason));
const SAFE_ERROR_NAME_PATTERN = /^[A-Z][A-Za-z0-9_]{1,47}$/u;
const SAFE_ERROR_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{1,63}$/u;

/** 异常 message/detail/stack 可能含整段模型输入，生产日志仅投影已分类的事实。 */
export function executionFailureLogFields({ attribution }: { attribution?: ErrorAttribution }) {
  const reason = attribution?.reason;
  const providerErrorCode = attribution?.providerErrorCode;
  return {
    reason: reason && modelFailureReasons.has(reason) ? reason : ModelFailureReason.Unknown,
    ...(attribution?.errorPhase ? { errorPhase: attribution.errorPhase } : {}),
    ...(attribution?.statusCode ? { statusCode: attribution.statusCode } : {}),
    ...(attribution?.retryable !== undefined ? { retryable: attribution.retryable } : {}),
    // 原因：除纯数字错误码与 HTTP/2 断流码外，Anthropic 等协议使用机器可读错误类型（如 invalid_request_error）。
    // 修复依据：仅允许匹配受限安全标识符模式 SAFE_ERROR_CODE_PATTERN 或 1-6 位数字，严禁自由文本落盘。
    ...(SAFE_ERROR_CODE_PATTERN.test(providerErrorCode ?? "") ||
    /^\d{1,6}$/u.test(providerErrorCode ?? "")
      ? { providerErrorCode }
      : {}),
  };
}

/**
 * 原因：非模型路径的内部异常在 turn.failed 日志中因 attribution 缺失仅记录 reason:"unknown"，
 * 排障无法分辨异常类型或系统错误码。
 * 修复依据：严格禁写 message/detail/stack 等自由文本，仅沿 cause 链提取受白名单格式约束的
 * 机器可读分类字段（CoreErrorType、受限外部故障码、最内层 Error 类名与字母开头的错误码）。
 */
export function extractSafeTurnErrorDiagnostics(
  error: unknown,
  externalFaultCode?: string,
): Record<string, string> {
  const fields: Record<string, string> = {};
  if (error && typeof error === "object") {
    const type = (error as { type?: unknown }).type;
    if (typeof type === "string" && SAFE_ERROR_CODE_PATTERN.test(type)) {
      fields.errorType = type;
    }
  }
  if (externalFaultCode && SAFE_ERROR_CODE_PATTERN.test(externalFaultCode)) {
    fields.externalFaultCode = externalFaultCode;
  }

  let current: unknown = error;
  const seen = new WeakSet<object>();
  let causeErrorName: string | undefined;
  let causeErrorCode: string | undefined;
  for (let depth = 0; depth <= 6; depth += 1) {
    if (!current || typeof current !== "object" || seen.has(current)) break;
    seen.add(current);
    const record = current as Record<string, unknown>;
    if (typeof record.name === "string" && SAFE_ERROR_NAME_PATTERN.test(record.name)) {
      causeErrorName = record.name;
    }
    const rawCode =
      typeof record.code === "string"
        ? record.code
        : typeof record.errorCode === "string"
          ? record.errorCode
          : undefined;
    if (rawCode && SAFE_ERROR_CODE_PATTERN.test(rawCode)) {
      causeErrorCode = rawCode;
    }
    if (record.cause === undefined) break;
    current = record.cause;
  }
  if (causeErrorName) fields.causeErrorName = causeErrorName;
  if (causeErrorCode) fields.causeErrorCode = causeErrorCode;
  return fields;
}
