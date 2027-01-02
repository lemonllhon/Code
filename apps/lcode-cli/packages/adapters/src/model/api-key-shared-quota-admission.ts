import {
  RoutingError,
  type ProviderRoutingPolicy,
  type RoutingRecovery,
  type RoutingRecoveryPermit,
  type RoutingWindow,
  type SharedQuotaInput,
} from "@lcode/provider";

/** reserve 与 dispatch 共用同一硬门；派发前的新读数不能绕过先前保留线。 */
export function assertSharedWindow(input: {
  window: RoutingWindow;
  demand?: number;
  held: number;
  own?: number;
  now: number;
  quality?: "bound" | "estimated";
  rules?: ProviderRoutingPolicy["reserveRules"];
  probe?: boolean;
  scope?: "pool" | "key";
}): void {
  const { window, demand, held, own = 0, now, quality, rules, scope } = input;
  const details = scope ? { scope } : undefined;
  if (window.kind === "informational") return;
  if (window.expiresAt !== undefined && window.expiresAt <= now)
    throw new RoutingError("quota-exhausted", details);
  if (
    input.probe &&
    !rules?.some((rule) => rule.mode === "hard" && rule.resourceId === window.resourceId)
  )
    return;
  const left = window.remaining === undefined ? undefined : window.remaining - held + own;
  if (
    (window.quality === "fresh" && window.usedPercent !== undefined && window.usedPercent >= 100) ||
    (left !== undefined && left <= 0)
  )
    throw new RoutingError("quota-exhausted", details);
  if (
    left === undefined ||
    demand === undefined ||
    window.kind === "unknown" ||
    window.stableId === false ||
    window.quality !== "fresh" ||
    (window.unit?.includes("tokens") && quality === "estimated") ||
    (window.resetAt !== undefined && window.resetAt <= now) ||
    (window.expiresAt !== undefined && window.expiresAt <= now)
  )
    throw new RoutingError("reserve-unverifiable", details);
  if (demand > left) throw new RoutingError("quota-exhausted", details);
  const rule = rules?.find((rule) => rule.resourceId === window.resourceId && rule.mode === "hard");
  if (rule) {
    if (window.limit === undefined) throw new RoutingError("reserve-unverifiable", details);
    if (((left - demand) / window.limit) * 100 < rule.minRemainingPercent)
      throw new RoutingError("quota-exhausted", details);
  }
}

export function assertMissingHardReserveRules(
  rules: ProviderRoutingPolicy["reserveRules"],
  state: {
    current: Record<string, string>;
    resources: Record<string, { window: RoutingWindow }>;
  },
  scope: "pool" | "key",
): void {
  if (
    rules?.some(
      (rule) =>
        rule.mode === "hard" &&
        !Object.values(state.current).some(
          (key) => state.resources[key]!.window.resourceId === rule.resourceId,
        ),
    )
  )
    throw new RoutingError("reserve-unverifiable", { scope });
}

/** 共享恢复许可拒绝时补齐精确作用域（pool / key / model），供 acquire 决定换 Key 或换池。 */
export function reserveSharedRecovery(
  recovery: RoutingRecovery,
  keys: readonly [pool: string, key: string, model: string],
  leaseId: string,
  now: number,
  explicitPool: boolean,
  input: SharedQuotaInput,
): RoutingRecoveryPermit {
  // 私有窗口只交给对应资源的恢复许可，不能并入池余额。
  if (input.keyWindows)
    recovery.observeQuotaRecovery(keys[1], input.keyWindows, now, input.quotaReadStartedAt);
  if (input.modelWindows)
    recovery.observeQuotaRecovery(keys[2], input.modelWindows, now, input.quotaReadStartedAt);
  try {
    return recovery.reserve(keys, leaseId, now);
  } catch (error) {
    if (error instanceof RoutingError && error.code === "route-cooling") {
      const scope = recovery.blockingInfo([keys[0]], now, leaseId)
        ? explicitPool
          ? "pool"
          : "key"
        : recovery.blockingInfo([keys[1]], now, leaseId)
          ? "key"
          : "model";
      throw new RoutingError("route-cooling", { ...error.details, scope });
    }
    throw error;
  }
}
