import type { Logger } from "@lcode/contracts";
import { MAX_RATE_LIMIT_DELAY_MS, readRateLimitHint, readRateLimitScope } from "@lcode/provider";
import {
  PROVIDER_ROUTING_FAILOVER_HEADER,
  type RoutingFailureInfo,
  type RoutingUsage,
} from "@lcode/shared";
import { inspectTransportFailureCause } from "./failure-inspection.js";

/** 准入明确未派发时没有可归一化的租约；未知消费或已提交输出仍由原 owner 保守结算。 */
export function shouldReportRoutingFailure(
  routing: RoutingFailureInfo | undefined,
  outputCommitted = false,
): boolean {
  return outputCommitted || routing?.dispatch !== "unsent";
}

const FEEDBACK_TIMEOUT = 5000;
export function routingFailure(
  statusCode: number | undefined,
  headers: Record<string, string> | undefined,
  outputCommitted = false,
  cancelled = false,
): RoutingUsage {
  const values = new Headers(headers);
  const hint = readRateLimitHint(values);
  // 流内失败可能没有物理 429 回执。反馈协议只传时长和范围，须保留明确的额度期限约束。
  const scope =
    readRateLimitScope(values) ??
    (statusCode === 429 && hint.resetAt !== undefined ? hint.scope : undefined);
  const codexCredit = statusCode === 402 && values.get("x-lcode-credit-exhausted") === "codex";
  const accountFailover = values.get(PROVIDER_ROUTING_FAILOVER_HEADER) === "account";
  return {
    outcome: cancelled ? "cancelled" : "failed",
    replaySafeFailure:
      !cancelled &&
      !outputCommitted &&
      (codexCredit || accountFailover || [400, 401, 403, 429].includes(statusCode ?? 0)),
    ...(statusCode !== undefined && statusCode >= 400 && statusCode <= 599 ? { statusCode } : {}),
    ...(codexCredit ||
    (statusCode === 402 && accountFailover) ||
    statusCode === 429 ||
    (statusCode !== undefined && statusCode >= 500)
      ? { retryAfterMs: Math.min(MAX_RATE_LIMIT_DELAY_MS, hint.delayMs) }
      : {}),
    ...(scope ? { rateLimitScope: scope } : {}),
  };
}

export function createRoutingFeedback(
  fetch: typeof globalThis.fetch,
  baseURL: string,
  apiKey: string | undefined,
  logger?: Logger,
) {
  let state = { pending: false, attempts: 0, delivered: false };
  const send = async (usage: RoutingUsage) => {
    const body = JSON.stringify(usage);
    state = { pending: true, attempts: 0, delivered: false };
    let statusCode: number | undefined;
    let failureKind: "http" | "timeout" | "network" | undefined;
    let lastCause: { causeCode?: string; causeType?: string } | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      state.attempts++;
      try {
        const response = await fetch(`${baseURL}/routing/usage`, {
          method: "POST",
          headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(FEEDBACK_TIMEOUT),
        });
        await response.body?.cancel();
        if (response.ok) {
          state.pending = false;
          state.delivered = true;
          return;
        }
        statusCode = response.status;
        failureKind = "http";
        lastCause = undefined;
        if (response.status < 500 && response.status !== 429) break;
      } catch (error) {
        statusCode = undefined;
        failureKind =
          error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)
            ? "timeout"
            : "network";
        lastCause = inspectTransportFailureCause(error);
        /* 网络未知只重试不可变反馈，不重放模型 POST。 */
      }
    }
    state.pending = false;
    logger?.warn(
      "Routing feedback unconfirmed after bounded retries; conservative reservation retained",
      {
        event: "model.routing.feedback_unconfirmed",
        module: "adapters.model",
        status: "failed",
        attempts: state.attempts,
        statusCode,
        failureKind,
        ...lastCause,
        outcome: usage.outcome,
      },
    );
  };
  return Object.assign(send, { diagnostics: () => ({ ...state }) });
}
