import { isProviderBusinessError } from "@lcode/adapters/model";
import type { OutputTokenProbeAttempt } from "@lcode/contracts";
import { MAX_OUTPUT_TOKEN_PROBE_CANDIDATE, type ModelOutputTokenDiscovery } from "@lcode/shared";

const START_TOKENS = 1024;
const MIN_PROBE_TOKENS = 16;
const MAX_ATTEMPTS = 8;
const VALIDATION_STATUSES = new Set([400, 422]);
const API_CALL_ERROR = Symbol.for("vercel.ai.error.AI_APICallError");
type Rejection = "range" | "unknown" | { reportedMaximum: number };
type Observation = "accepted" | Rejection;

export async function measureOutputTokenRange(
  probe: (value: number) => Promise<Observation>,
  signal?: AbortSignal,
): Promise<ModelOutputTokenDiscovery> {
  let accepted = 0;
  let rejected: number | undefined;
  let reportedMaximum: number | undefined;
  let candidate = START_TOKENS;
  for (let attempt = 0; attempt < MAX_ATTEMPTS && !signal?.aborted; attempt += 1) {
    const outcome = await probe(candidate);
    if (signal?.aborted || outcome === "unknown") break;
    if (outcome === "accepted") accepted = candidate;
    else {
      rejected = candidate;
      if (
        typeof outcome === "object" &&
        outcome.reportedMaximum > accepted &&
        outcome.reportedMaximum < candidate
      )
        reportedMaximum = outcome.reportedMaximum;
    }
    // 明确数值只是选择下一候选的提示，仍测试 n 和 n+1 才会确认相邻边界。
    if (
      reportedMaximum &&
      reportedMaximum > accepted &&
      (rejected === undefined || reportedMaximum < rejected)
    ) {
      candidate = reportedMaximum;
    } else if (reportedMaximum === accepted && rejected !== undefined && rejected - accepted > 1) {
      candidate = accepted + 1;
      reportedMaximum = undefined;
    } else if (rejected === undefined) {
      if (candidate === MAX_OUTPUT_TOKEN_PROBE_CANDIDATE) break;
      candidate = Math.min(candidate * 4, MAX_OUTPUT_TOKEN_PROBE_CANDIDATE);
    } else {
      // 只有已经建立成功下界时，明确的范围错误才构成较高的失败边界。
      if (accepted === 0) {
        if (candidate === MIN_PROBE_TOKENS) break;
        candidate = Math.max(MIN_PROBE_TOKENS, Math.floor(candidate / 4));
      } else {
        if (rejected - accepted <= 1) break;
        candidate = accepted + Math.floor((rejected - accepted) / 2);
      }
    }
  }
  return accepted > 0
    ? {
        source: "measured",
        acceptedThrough: accepted,
        ...(rejected === undefined ? {} : { rejectedAt: rejected }),
      }
    : { source: "unknown" };
}

export function classifyOutputTokenRejection(
  error: unknown,
  field: OutputTokenProbeAttempt["field"],
): Rejection {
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
): Rejection {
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
