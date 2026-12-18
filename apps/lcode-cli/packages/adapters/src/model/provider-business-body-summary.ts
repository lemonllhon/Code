import { stripHtmlAndSanitizeCredentials } from "./provider-error-sanitization.js";

export function summarizeProviderBusinessBody(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    keys: Object.keys(record).slice(0, 20),
  };

  copyScalar(record, summary, "success");
  copyScalar(record, summary, "code");
  copyScalar(record, summary, "error_code");
  copyScalar(record, summary, "msg");
  copyScalar(record, summary, "message");
  copyScalar(record, summary, "request_id");
  copyScalar(record, summary, "requestId");

  const error = record.error;
  if (error !== null && typeof error === "object" && !Array.isArray(error)) {
    const errorRecord = error as Record<string, unknown>;
    const errorSummary: Record<string, unknown> = {
      keys: Object.keys(errorRecord).slice(0, 20),
    };
    copyScalar(errorRecord, errorSummary, "code");
    copyScalar(errorRecord, errorSummary, "error_code");
    copyScalar(errorRecord, errorSummary, "upstream_code");
    copyScalar(errorRecord, errorSummary, "msg");
    copyScalar(errorRecord, errorSummary, "message");
    copyScalar(errorRecord, errorSummary, "request_id");
    copyScalar(errorRecord, errorSummary, "requestId");
    copyScalar(errorRecord, errorSummary, "type");
    // 区分网关省略参数和明确指向其他参数，避免连通性检测误重试，同时不记录任意参数名。
    const param = errorRecord.param;
    if (param != null)
      errorSummary.param =
        param === "reasoning.effort" ||
        param === "reasoning_effort" ||
        param === "reasoning" ||
        param === "thinking" ||
        param === "thinking.type" ||
        param === "enable_thinking" ||
        param === "output_config.effort" ||
        param === "service_tier" ||
        param === "speed"
          ? param
          : "other";
    summary.error = errorSummary;
  }

  return summary;
}

function copyScalar(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
): void {
  const value = source[key];
  if (typeof value === "string") {
    target[key] = stripHtmlAndSanitizeCredentials(value, 500) ?? "";
    return;
  }
  if (
    value === undefined ||
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    target[key] = value;
  }
}
