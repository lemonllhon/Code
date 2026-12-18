import { ModelRetryBudget, getCurrentModelInvocationContext } from "@lcode/contracts";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";
import { isProviderBusinessError } from "./model-execution.js";
import { readStructuredApiCallFailureDetails } from "./failure-api-call-details.js";
import type { OutputTokenProbeAttempt } from "@lcode/contracts";
import { MAX_OUTPUT_TOKEN_PROBE_CANDIDATE } from "@lcode/shared";

const VALIDATION_STATUSES = new Set([400, 422]);
const API_CALL_ERROR = Symbol.for("vercel.ai.error.AI_APICallError");
export type OutputTokenRejection = "range" | "unknown" | { reportedMaximum: number };

export function classifyOutputTokenRejection(
  error: unknown,
  field: OutputTokenProbeAttempt["field"],
): OutputTokenRejection {
  if (!field) return "unknown";
  for (let depth = 0; depth < 12 && error instanceof Error; depth++, error = error.cause) {
    if (isProviderBusinessError(error)) {
      return VALIDATION_STATUSES.has(error.responseStatus ?? 0)
        ? readFieldRangeMessage(error.providerMessage, field)
        : "unknown";
    }
    if (Reflect.get(error, API_CALL_ERROR) === true) {
      const api = error as Error & {
        statusCode?: number;
        data?: { error?: { message?: unknown } };
      };
      if (!VALIDATION_STATUSES.has(api.statusCode ?? 0)) return "unknown";
      const candidateMessage =
        api.data?.error?.message ??
        readStructuredApiCallFailureDetails(api)?.providerErrorMessage ??
        api.message;
      return readFieldRangeMessage(candidateMessage, field);
    }
  }
  return "unknown";
}

function readFieldRangeMessage(
  message: unknown,
  field: NonNullable<OutputTokenProbeAttempt["field"]>,
): OutputTokenRejection {
  if (typeof message !== "string" || message.length > 2048) return "unknown";
  const text = message.toLowerCase();
  const afterField = new RegExp(`\\b${field}\\b["'\`]?\\s*(.{0,150})`, "u").exec(text)?.[1];
  if (!afterField) return "unknown";
  // 原因：Anthropic 原生返回 `max_tokens: <sent> > <max>, which is the maximum...`，
  // FastAPI/Pydantic 兼容网关返回 `max_tokens: Input should be less than or equal to <max>`，
  // 旧正则仅识别 OpenAI 风格 `must be at most`，导致无法自动收敛输出预算重试。
  // 修复依据：精确匹配上述两类结构化上限数值，仅接受正整数上限并保持单次安全收敛。
  const fixedMaximum =
    /^:?\s*(?:(?:input|value)\s+)?(?:(?:must|should) be (?:at most|less than or equal to|<=)|maximum (?:is|of))\s*([1-9]\d{0,8})\b(?![,.]\d)/u.exec(
      afterField,
    ) ?? /^:?\s*\d+\s*>\s*([1-9]\d{0,8})\b(?![,.]\d)\s*,?\s*which is the maximum\b/u.exec(afterField);
  if (fixedMaximum) {
    const reportedMaximum = Number(fixedMaximum[1]);
    if (reportedMaximum > 0 && reportedMaximum < MAX_OUTPUT_TOKEN_PROBE_CANDIDATE)
      return { reportedMaximum };
  }
  return /^:?\s*(?:is |was |(?:input|value)\s+)?(?:out(?:side)? (?:of )?(?:the )?(?:allowed )?range|(?:must|should) be (?:at most|less than|between)|exceeds? (?:the )?(?:maximum|limit)|too (?:large|high)|<=)/u.test(
    afterField,
  )
    ? "range"
    : "unknown";
}

const OUTPUT_FIELDS = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;

export function outputTokenFallbackForAttempt(
  request: AiSdkModelTextRequest,
  resolved: ResolvedAiSdkModel,
  error: unknown,
): number | undefined {
  if (
    request.modelRetryBudget === ModelRetryBudget.SingleAttempt ||
    request.abortSignal?.aborted ||
    getCurrentModelInvocationContext()?.outputTokenProbe
  )
    return undefined;
  const body = resolved.rawRequestBodyCapture?.body;
  if (!body || request.maxOutputTokens === undefined) return undefined;
  const fields = OUTPUT_FIELDS.filter((key) => Object.hasOwn(body, key));
  const field = fields[0];
  // 同一字段的上限错误才允许缩减。固定或多字段映射无法保证改预算会改掉被拒绝的值。
  if (fields.length !== 1 || !field || body[field] !== request.maxOutputTokens) return undefined;
  const result = classifyOutputTokenRejection(error, field);
  return typeof result === "object" && result.reportedMaximum < request.maxOutputTokens
    ? result.reportedMaximum
    : undefined;
}
