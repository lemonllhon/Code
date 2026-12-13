import type { SharedQuotaFeedback } from "@lcode/provider";
import { sharedRecovery, type SharedQuotaState } from "./api-key-shared-quota-state.js";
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
    // 402 与带显式 key/pool/shared 作用域的余额耗尽响应必须写入共享恢复表，
    // 防止跨进程和其他策略继续把请求打向已耗尽的 Key/池。
    const isScopedQuotaExhaustion =
      observed.statusCode === 402 ||
      (observed.statusCode !== undefined &&
        observed.statusCode >= 400 &&
        (observed.rateLimitScope === "key" ||
          observed.rateLimitScope === "pool" ||
          observed.rateLimitScope === "shared"));
    if (
      observed.rateLimitScope !== "request" &&
      (observed.statusCode === 429 ||
        (observed.statusCode !== undefined && observed.statusCode >= 500) ||
        isScopedQuotaExhaustion)
    ) {
      const prefix =
        observed.rateLimitScope === "provider" ||
        (observed.statusCode === 429 && observed.rateLimitScope === undefined)
          ? "provider"
          : observed.rateLimitScope === "shared" || observed.rateLimitScope === "pool"
            ? "pool"
            : observed.rateLimitScope === "key" || observed.statusCode === 402
              ? "key:"
              : "model:";
      recovery.fail(
        lease.recoveryPermit,
        Object.keys(lease.recoveryPermit.versions).filter((key) => key.startsWith(prefix)),
        now + (observed.retryAfterMs ?? 1000),
      );
    }
    recovery.observe(lease.recoveryPermit, observed.outcome, now);
  }
}
