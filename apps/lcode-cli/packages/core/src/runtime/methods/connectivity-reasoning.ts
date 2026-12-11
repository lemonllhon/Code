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
    // 有业务码的拒绝由 fetch 包装；部分兼容网关只给 SDK 一个 HTTP 错误和 error.param。
    const business = error.isProviderBusinessError === true;
    const status = business ? error.responseStatus : error.statusCode;
    if (status !== 400 && status !== 422) continue;
    const body = business ? error.responseBodySummary : error.data;
    const details = isPlainRecord(body) && isPlainRecord(body.error) ? body.error : undefined;
    if (!business && !details) continue;
    const param = details?.param;
    if (param != null) {
      if (
        ![
          "reasoning.effort",
          "reasoning_effort",
          "reasoning",
          "thinking",
          "thinking.type",
          "enable_thinking",
          "output_config.effort",
        ].includes(String(param))
      )
        return false;
      const code = business ? error.providerCode : details?.code;
      return (
        code == null ||
        [
          "unsupported_value",
          "invalid_value",
          "unsupported_parameter",
          "unknown_parameter",
          "invalid_request_error",
        ].includes(String(code))
      );
    }
    const message = business ? error.providerMessage : details?.message;
    if (typeof message !== "string") return false;
    if (
      /^(?:unsupported|unknown|unrecognized) (?:parameter|field): ['"`]?(?:reasoning(?:\.effort|_effort)?|thinking(?:\.type)?|enable_thinking|output_config\.effort)['"`]?(?:[.!]|$)/iu.test(
        message,
      )
    )
      return true;
    // param 缺失时，仅接受列出推理档位且排除被拒值的枚举错误，避免误判其他 400。
    const match =
      /^Unsupported value: '([^'\r\n]+)'(?: is not supported with the '[^'\r\n]+' model)?\. Supported values are: (.+)\.$/iu.exec(
        message,
      );
    if (!match) return false;
    const supported = [...match[2]!.matchAll(/'([^']+)'/gu)].map((value) => value[1]);
    return supported.includes("low") && supported.includes("high") && !supported.includes(match[1]);
  }
  return false;
}
