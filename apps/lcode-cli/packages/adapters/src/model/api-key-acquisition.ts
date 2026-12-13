import { RoutingError, waitForRateLimitDelay } from "@lcode/provider";
import type { ApiKeyLease } from "./api-key-lease.js";
export type OutsideApiKeyTicket = (
  wait: () => Promise<void>,
  signal?: AbortSignal,
) => Promise<void>;
export interface ApiKeyAcquireExclusions {
  readonly keys: ReadonlySet<string>;
  readonly pools: ReadonlySet<string>;
  readonly attemptIndex: number;
}
interface AcquisitionHost {
  signal: AbortSignal;
  waitMs(): number;
  indexReady(): boolean;
  prepareIndex(signal: AbortSignal): Promise<void>;
  prepareInline(signal: AbortSignal): boolean;
  reserve(exclusions?: ApiKeyAcquireExclusions): ApiKeyLease;
  prepareShared?(lease: ApiKeyLease, signal: AbortSignal): Promise<ApiKeyLease>;
}

const MAX_SHARED_FALLBACKS = 32;
const SHARED_SKIPPABLE_CODES = new Set([
  "route-cooling",
  "quota-exhausted",
  "reserve-unverifiable",
]);

function mergeAcquireFailure(current: RoutingError | undefined, next: RoutingError): RoutingError {
  if (!current) return next;
  if (current.code === "route-cooling" && next.code === "route-cooling") {
    const a = current.details.retryAt;
    const b = next.details.retryAt;
    const retryAt = a !== undefined && b !== undefined ? Math.min(a, b) : (a ?? b);
    const recoveryState =
      current.details.recoveryState === "cooling" || next.details.recoveryState === "cooling"
        ? "cooling"
        : (current.details.recoveryState ?? next.details.recoveryState);
    return new RoutingError("route-cooling", {
      ...current.details,
      ...(recoveryState ? { recoveryState } : {}),
      ...(retryAt !== undefined ? { retryAt } : {}),
    });
  }
  if (current.code === "route-cooling") return current;
  if (next.code === "route-cooling") return next;
  if (current.code === "quota-exhausted") return current;
  if (next.code === "quota-exhausted") return next;
  return current;
}

/** 仅编排原池的 admission，等待不占 Key/Token 预留，也不增加 Runner 尝试。 */
export async function acquireApiKeyLease(
  host: AcquisitionHost,
  outside: OutsideApiKeyTicket,
): Promise<ApiKeyLease> {
  const signal = host.signal;
  const excludedKeys = new Set<string>();
  const excludedPools = new Set<string>();
  let attemptIndex = 0;
  let fallbackError: RoutingError | undefined;

  for (;;) {
    signal.throwIfAborted();
    if (host.waitMs() > 0)
      await outside(async () => {
        for (;;) {
          signal.throwIfAborted();
          const delay = host.waitMs();
          if (delay === 0) return;
          await waitForRateLimitDelay(delay, signal);
        }
      }, signal);
    // 小目录在一个有界片段内即可完成，不为纯同步计算额外释放/重获物理 admission。
    if (!host.indexReady() && !host.prepareInline(signal)) {
      try {
        await outside(() => host.prepareIndex(signal), signal);
      } catch (error) {
        if (error instanceof RoutingError && error.code === "policy-conflict" && !signal.aborted)
          continue;
        throw error;
      }
    }
    signal.throwIfAborted();
    // admission 重获期间 profile 可被 LRU 淘汰或并发 429 失效；预留前必须重读。
    if (host.waitMs() > 0 || !host.indexReady()) continue;
    let lease: ApiKeyLease;
    try {
      lease = host.reserve(
        attemptIndex > 0 ? { keys: excludedKeys, pools: excludedPools, attemptIndex } : undefined,
      );
    } catch (error) {
      if (fallbackError && error instanceof RoutingError) {
        // 本轮局部排除后已无更多本地候选；优先返回共享 owner 的真实冷却/耗尽事实。
        throw attemptIndex > 0 && excludedKeys.size + excludedPools.size > 0
          ? fallbackError
          : mergeAcquireFailure(fallbackError, error);
      }
      if (fallbackError) throw fallbackError;
      throw error;
    }
    if (!host.prepareShared || !lease.sharedQuotaInput) return lease;
    try {
      let prepared!: ApiKeyLease;
      await outside(async () => {
        prepared = await host.prepareShared!(lease, signal);
      }, signal);
      return prepared;
    } catch (error) {
      lease.release();
      // 共享文件 owner 为唯一权威；当单 Key 或单 Pool 被共享 owner 拒绝（非 provider 级、非 IO 故障）时，
      // 在本次 acquire 内局部排除该候选/池并有界重选下一健康候选，修复主备/优选被死锁在冷却主 Key 的缺陷。
      if (
        error instanceof RoutingError &&
        error.details.scope !== "provider" &&
        SHARED_SKIPPABLE_CODES.has(error.code) &&
        !signal.aborted
      ) {
        fallbackError = mergeAcquireFailure(fallbackError, error);
        const explicitPool = lease.key.routing?.quotaPoolId;
        if (error.details.scope === "pool" && explicitPool) excludedPools.add(explicitPool);
        else excludedKeys.add(lease.key.id);
        if (++attemptIndex < MAX_SHARED_FALLBACKS) continue;
        throw fallbackError;
      }
      throw error;
    }
  }
}
