import { quotaRecoveryHint, routingDemand, type SharedQuotaFeedback } from "@lcode/provider";
import type { RoutingTokens } from "@lcode/shared";
import {
  poolRecoveryWindows,
  sharedRecovery,
  type SharedQuotaState,
} from "./api-key-shared-quota-state.js";
import { isApiQuotaFailure } from "./api-key-quota-recovery.js";
export function applySharedRecoveryFeedback(
  state: SharedQuotaState,
  lease: SharedQuotaState["leases"][string],
  observed: SharedQuotaFeedback,
  now: number,
) {
  const recovery = sharedRecovery(state);
  if (lease.recoveryPermit) {
    if (
      observed.outcome === "failed" &&
      observed.statusCode === undefined &&
      (lease.state === "dispatched" || lease.state === "ended")
    )
      recovery.fail(
        lease.recoveryPermit,
        Object.keys(lease.recoveryPermit.versions).filter((key) => key.startsWith("model:")),
        now + 1000,
      );
    // HTTP 状态不能替代实际作用域。模型额度耗尽只冷却当前 Key 上的模型，
    // 普通参数错误即使带 model 也不能当成余额不足。
    const scopedAuth =
      (observed.statusCode === 401 || observed.statusCode === 403) &&
      observed.rateLimitScope !== undefined;
    if (
      observed.rateLimitScope !== "request" &&
      (observed.statusCode === 429 ||
        (observed.statusCode !== undefined && observed.statusCode >= 500) ||
        observed.statusCode === 402 ||
        observed.quotaExhausted ||
        scopedAuth)
    ) {
      const prefix =
        observed.rateLimitScope === "provider" ||
        (observed.statusCode === 429 && observed.rateLimitScope === undefined)
          ? "provider"
          : observed.rateLimitScope === "shared" || observed.rateLimitScope === "pool"
            ? "pool"
            : observed.rateLimitScope === "key" ||
                (observed.statusCode === 402 && !observed.rateLimitScope)
              ? "key:"
              : "model:";
      recovery.failHttp(
        lease.recoveryPermit,
        Object.keys(lease.recoveryPermit.versions).filter((key) => key.startsWith(prefix)),
        now,
        observed,
        prefix !== "provider" && isApiQuotaFailure(observed)
          ? quotaRecoveryHint(
              prefix === "pool"
                ? poolRecoveryWindows(state)
                : prefix === "key:"
                  ? (observed.keyWindows ?? [])
                  : (observed.modelWindows ?? []),
              now,
            )
          : undefined,
      );
    }
    recovery.observe(lease.recoveryPermit, observed.outcome, now);
  }
}
export function settleSharedUsage(
  state: SharedQuotaState,
  lease: SharedQuotaState["leases"][string],
  actual: Readonly<Record<string, number>>,
  tokens?: RoutingTokens,
) {
  if (
    Object.values(tokens ?? {}).some((value) => value !== undefined) ||
    Object.keys(actual).length
  )
    lease.feedbackComplete = true;
  if (tokens) {
    const accepted = (lease.actualTokens ??= {});
    for (const field of ["input", "output", "total"] as const)
      if (tokens[field] !== undefined && !Object.hasOwn(accepted, field))
        accepted[field] = tokens[field];
  }
  for (const key of new Set([...Object.keys(lease.demands), ...(lease.watched ?? [])])) {
    const window = state.resources[key]!.window;
    const value = Object.hasOwn(actual, window.resourceId)
      ? actual[window.resourceId]
      : routingDemand(undefined, window.resourceId, window.unit, lease.actualTokens);
    if (value !== undefined && !Object.hasOwn(lease.actual, key)) lease.actual[key] = value;
  }
}
