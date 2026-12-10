import { ModelRetryBudget, getCurrentModelInvocationContext } from "@lcode/contracts";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";
import { isProviderBusinessError } from "./model-execution.js";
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
      return VALIDATION_STATUSES.has(api.statusCode ?? 0)
        ? readFieldRangeMessage(api.data?.error?.message ?? api.message, field)
        : "unknown";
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
  const fixedMaximum =
    /^(?:must be (?:at most|less than or equal to)|must be <=|maximum (?:is|of))\s*([1-9]\d{0,8})\b(?![,.]\d)/u.exec(
      afterField,
    );
  if (fixedMaximum) {
    const reportedMaximum = Number(fixedMaximum[1]);
    if (reportedMaximum > 0 && reportedMaximum < MAX_OUTPUT_TOKEN_PROBE_CANDIDATE)
      return { reportedMaximum };
  }
  return /^(?:is |was )?(?:out(?:side)? (?:of )?(?:the )?(?:allowed )?range|must be (?:at most|less than|between)|exceeds? (?:the )?(?:maximum|limit)|too (?:large|high)|<=)/u.test(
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
