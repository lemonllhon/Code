import { isPlainRecord } from "../helpers/data.js";

export function connectivityReasoningRetryLevel(
  initial: string,
  values: readonly string[],
): "low" | "enabled" | undefined {
  if (initial !== "disabled" && initial !== "none") return undefined;
  if (values.includes("low")) return "low";
  if (values.length === 2 && values.includes("enabled")) return "enabled";
  return undefined;
}

export function isUnsupportedReasoningEffort(error: unknown): boolean {
  for (let depth = 0; depth < 8 && isPlainRecord(error); depth += 1, error = error.cause) {
    if (error.isProviderBusinessError !== true) continue;
    if (
      (error.responseStatus !== 400 && error.responseStatus !== 422) ||
      error.providerCode !== "unsupported_value"
    )
      return false;
    const summary = error.responseBodySummary;
    const param =
      isPlainRecord(summary) && isPlainRecord(summary.error) ? summary.error.param : undefined;
    if (param === "reasoning.effort" || param === "reasoning_effort") return true;
    if (param != null || typeof error.providerMessage !== "string") return false;

    // 网关可能省略 param，只接受明确拒绝 none 且列出推理档位的 OpenAI 错误格式。
    const supported =
      /^Unsupported value: 'none'(?: is not supported with the '[^'\r\n]+' model)?\. Supported values are: (.+)\.$/iu
        .exec(error.providerMessage)?.[1]
        ?.toLowerCase();
    return (
      supported !== undefined &&
      supported.includes("'low'") &&
      supported.includes("'high'") &&
      !supported.includes("'none'")
    );
  }
  return false;
}
