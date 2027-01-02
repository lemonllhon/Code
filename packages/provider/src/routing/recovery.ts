import { RoutingError } from "./error.js";
import {
  cooldownStage,
  cooldownStageHint,
  isUnscopedRateLimit,
  providerCooldownDelay,
  type HttpCooldownFeedback,
} from "./http-cooldown.js";
import type { RoutingFailureInfo, RoutingWindow } from "@lcode/shared/provider-routing";
import { compareQuotaRecovery, mergeQuotaHints } from "./quota-recovery.js";

export interface RoutingRecoveryEntry {
  revision: number;
  failedFrom?: number;
  recoveryHint?: string;
  retryAt: number;
  phase: "healthy" | "cooling" | "probing" | "uncertain";
  probe?: string;
  dispatched?: boolean;
  physicalEnded?: boolean;
  outcome?: "success" | "failed" | "cancelled";
}
export interface RoutingRecoveryPermit {
  token: string;
  versions: Record<string, number>;
  probes: string[];
  dispatched?: boolean;
  physicalEnded?: boolean;
  outcome?: "success" | "failed" | "cancelled";
  failures?: Record<string, number>;
  closed?: boolean;
}
const FAILURE_BACKOFF_MS = 1000;

/** 原 owner 的恢复状态；不拥有额度、执行预算、定时器或第二条队列。传入记录可由 adapter 原子持久化。 */
export class RoutingRecovery {
  private readonly permits = new Map<string, RoutingRecoveryPermit>();
  /** 健康墓碑仅在所有引用退休后回收；closed permit 不能从 revision=0 复活旧故障。 */
  compact(live: Iterable<RoutingRecoveryPermit> = this.permits.values()): void {
    const referenced = new Set<string>();
    for (const permit of live)
      if (!permit.closed) for (const key of Object.keys(permit.versions)) referenced.add(key);
    for (const [key, entry] of Object.entries(this.state))
      if (entry.phase === "healthy" && !referenced.has(key)) delete this.state[key];
  }
  private close(permit: RoutingRecoveryPermit): void {
    if (!permit.physicalEnded || !permit.outcome) return;
    if (permit.probes.some((key) => this.matches(permit, key))) return;
    permit.closed = true;
    this.permits.delete(permit.token);
    this.compact();
  }
  constructor(
    private readonly state: Record<string, RoutingRecoveryEntry> = Object.create(null),
    live: Iterable<RoutingRecoveryPermit> = [],
  ) {
    for (const permit of live) if (!permit.closed) this.permits.set(permit.token, permit);
  }
  private get(key: string) {
    return Object.hasOwn(this.state, key) ? this.state[key] : undefined;
  }
  private endedCancellation(entry: RoutingRecoveryEntry): boolean {
    // 旧版本把已结束取消永久写成 uncertain；仅此可验证终态允许新 probe，不清除未知借记。
    return (
      entry.phase === "uncertain" && entry.physicalEnded === true && entry.outcome === "cancelled"
    );
  }
  private probeEligible(entry: RoutingRecoveryEntry, now: number): boolean {
    return (entry.phase === "cooling" && entry.retryAt <= now) || this.endedCancellation(entry);
  }
  blockingInfo(
    keys: readonly string[],
    now: number,
    ownToken?: string,
  ): Pick<RoutingFailureInfo, "recoveryState" | "retryAt"> | undefined {
    let blocked: RoutingRecoveryEntry | undefined;
    for (const key of keys) {
      const entry = this.get(key);
      if (
        !entry ||
        entry.phase === "healthy" ||
        this.probeEligible(entry, now) ||
        (ownToken !== undefined && entry.probe === ownToken)
      )
        continue;
      if (
        !blocked ||
        (blocked.phase === "cooling" && entry.phase !== "cooling") ||
        entry.phase === "uncertain"
      )
        blocked = entry;
    }
    if (!blocked) return undefined;
    return {
      recoveryState: blocked.phase as "cooling" | "probing" | "uncertain",
      ...(blocked.phase === "cooling" ? { retryAt: this.retryAt(keys) } : {}),
    };
  }
  available(keys: readonly string[], now: number): boolean {
    return keys.every((key) => {
      const entry = this.get(key);
      return !entry || entry.phase === "healthy" || this.probeEligible(entry, now);
    });
  }
  retryAt(keys: readonly string[]): number | undefined {
    const entries = keys
      .map((key) => this.get(key))
      .filter((entry): entry is RoutingRecoveryEntry =>
        Boolean(entry && entry.phase !== "healthy" && !this.endedCancellation(entry)),
      );
    if (!entries.length || entries.some((entry) => entry.phase !== "cooling")) return undefined;
    return Math.max(...entries.map((entry) => entry.retryAt));
  }

  reserve(keys: readonly string[], token: string, now: number): RoutingRecoveryPermit {
    const versions: Record<string, number> = {},
      probes: string[] = [];
    const blocked = this.blockingInfo(keys, now, token);
    if (blocked)
      throw new RoutingError("route-cooling", {
        ...blocked,
        phase: "admission",
        dispatch: "unsent",
      });
    for (const key of new Set(keys)) {
      const entry = this.get(key);
      if (entry && entry.phase !== "healthy") {
        if (entry.probe !== token) {
          if (this.endedCancellation(entry) && entry.probe) {
            const previous = this.permits.get(entry.probe);
            if (previous) {
              previous.closed = true;
              this.permits.delete(previous.token);
            }
          }
          entry.revision++;
          entry.phase = "probing";
          entry.probe = token;
          entry.dispatched = false;
          entry.physicalEnded = false;
          delete entry.outcome;
          delete entry.failedFrom;
        }
        probes.push(key);
      }
      versions[key] = entry?.revision ?? 0;
    }
    const permit = { token, versions, probes };
    this.permits.set(token, permit);
    return permit;
  }
  private matches(permit: RoutingRecoveryPermit, key: string): RoutingRecoveryEntry | undefined {
    if (permit.closed) return undefined;
    const entry = this.get(key);
    return entry && entry.probe === permit.token && entry.revision === permit.versions[key]
      ? entry
      : undefined;
  }
  dispatch(permit: RoutingRecoveryPermit, now: number): void {
    if (permit.closed) throw new RoutingError("owner-stale");
    for (const [key, revision] of Object.entries(permit.versions)) {
      const entry = this.get(key);
      if (
        (entry?.revision ?? 0) !== revision ||
        (entry && entry.phase !== "healthy" && entry.probe !== permit.token)
      )
        throw new RoutingError("route-cooling", {
          ...this.blockingInfo([key], now),
          phase: "dispatch",
          dispatch: "unsent",
        });
    }
    permit.dispatched = true;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (entry) entry.dispatched = true;
    }
  }
  cancel(permit: RoutingRecoveryPermit): void {
    if (permit.dispatched) return;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (!entry || entry.dispatched) continue;
      entry.phase = "cooling";
      entry.revision++;
      delete entry.probe;
    }
    permit.closed = true;
    this.permits.delete(permit.token);
    this.compact();
  }
  /** 仅 adapter 已证明尚未 fetch 时调用；网络失败不具备此证明。 */
  rollbackUnsent(permit: RoutingRecoveryPermit): void {
    permit.dispatched = false;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (entry) entry.dispatched = false;
    }
    this.cancel(permit);
  }
  /**
   * 原本地 owner 已被确认退出，无法补写探测结果。只退休恢复许可，保留原冷却时间；
   * 上游是否结束及用量均未知，不能走 finish、rollback 或成功恢复。
   */
  retireExitedProbe(permit: RoutingRecoveryPermit): boolean {
    if (!permit.dispatched || permit.closed) return false;
    let retired = false;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (!entry) continue;
      this.state[key] = {
        phase: "cooling",
        revision: entry.revision + 1,
        retryAt: entry.retryAt,
        ...(cooldownStage(entry.recoveryHint) ? { recoveryHint: entry.recoveryHint } : {}),
      };
      retired = true;
    }
    if (retired) {
      permit.closed = true;
      this.permits.delete(permit.token);
    }
    return retired;
  }
  /** 证明内容由原 adapter 解释；恢复只改变冷却版本，绝不退款或清除额度借记。 */
  recoveryHint(key: string): string | undefined {
    const entry = this.get(key);
    return entry?.phase === "cooling" && !cooldownStage(entry.recoveryHint)
      ? entry.recoveryHint
      : undefined;
  }
  recover(key: string, expectedHint: string): boolean {
    const entry = this.get(key);
    if (!expectedHint || !entry || this.recoveryHint(key) !== expectedHint) return false;
    this.state[key] = { revision: entry.revision + 1, retryAt: 0, phase: "healthy" };
    this.compact();
    return true;
  }
  observeQuotaRecovery(
    key: string,
    windows: readonly RoutingWindow[],
    now: number,
    readStartedAt?: number,
  ): boolean {
    const entry = this.get(key);
    if (entry?.phase !== "cooling" || !entry.recoveryHint) return false;
    const hint = entry.recoveryHint;
    const result = compareQuotaRecovery(hint, windows, now, readStartedAt);
    if (result === true) return this.recover(key, hint);
    if (result) entry.recoveryHint = result;
    return false;
  }
  failHttp(
    permit: RoutingRecoveryPermit,
    keys: readonly string[],
    now: number,
    feedback: HttpCooldownFeedback,
    recoveryHint?: string,
  ): void {
    if (!isUnscopedRateLimit(feedback)) {
      this.fail(permit, keys, now + providerCooldownDelay(feedback), recoveryHint);
      return;
    }
    for (const key of keys) {
      // 只有取得本代探测许可的请求能升级退避。首轮并发失败仍按同一档合并截止时间。
      const failures = cooldownStage(this.matches(permit, key)?.recoveryHint);
      this.fail(
        permit,
        [key],
        now + providerCooldownDelay(feedback, failures),
        cooldownStageHint(failures),
      );
    }
  }
  fail(
    permit: RoutingRecoveryPermit,
    keys: readonly string[],
    retryAt: number,
    recoveryHint?: string,
  ): void {
    if (permit.closed) return;
    for (const key of keys) {
      if (!Object.hasOwn(permit.versions, key)) continue;
      const failures = (permit.failures ??= {});
      if (Object.hasOwn(failures, key)) continue;
      failures[key] = retryAt;
      const previous = this.get(key);
      // 同一健康代次的并发失败合并最晚截止；probe 换代后迟到失败不再有写权限。
      if (previous?.phase === "cooling" && previous.failedFrom === permit.versions[key]) {
        previous.retryAt = Math.max(previous.retryAt, retryAt);
        // 并发非额度故障不能被另一个请求的额度恢复证明清除。
        if (previous.recoveryHint !== recoveryHint) {
          const merged = mergeQuotaHints(previous.recoveryHint, recoveryHint);
          if (merged) previous.recoveryHint = merged;
          else delete previous.recoveryHint;
        }
        continue;
      }
      if ((previous?.revision ?? 0) !== permit.versions[key]) continue;
      this.state[key] = {
        revision: (previous?.revision ?? 0) + 1,
        retryAt: Math.max(retryAt, previous?.retryAt ?? 0),
        phase: "cooling",
        failedFrom: permit.versions[key],
        ...(recoveryHint && recoveryHint.length <= 8192 ? { recoveryHint } : {}),
      };
    }
  }
  private settle(entry: RoutingRecoveryEntry, now: number): void {
    if (!entry.physicalEnded) return;
    if (entry.outcome === "success") {
      entry.phase = "healthy";
      entry.retryAt = 0;
      delete entry.recoveryHint;
      entry.revision++;
      delete entry.probe;
    } else if (entry.outcome === "failed" || entry.outcome === "cancelled") {
      // 取消已由物理终态确认时只退回冷却，不宣布健康，也不把未知用量当作零。
      entry.phase = "cooling";
      entry.retryAt = now + FAILURE_BACKOFF_MS;
      entry.revision++;
      delete entry.probe;
    } else entry.phase = "uncertain";
  }
  observe(
    permit: RoutingRecoveryPermit,
    outcome: "success" | "failed" | "cancelled" | "unknown" | undefined,
    now: number,
  ): void {
    if (permit.closed) return;
    if (outcome !== undefined && outcome !== "unknown") permit.outcome ??= outcome;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (!entry) continue;
      if (outcome !== undefined && outcome !== "unknown") entry.outcome ??= outcome;
      this.settle(entry, now);
    }
    this.close(permit);
  }
  finish(
    permit: RoutingRecoveryPermit,
    outcome: "success" | "failed" | "cancelled" | "unknown",
    now: number,
  ): void {
    if (permit.closed) return;
    permit.physicalEnded = true;
    for (const key of permit.probes) {
      const entry = this.matches(permit, key);
      if (entry) entry.physicalEnded = true;
    }
    this.observe(permit, outcome, now);
  }
  count(filter?: (resource: string) => boolean) {
    return Object.keys(this.state).filter((resource) => !filter || filter(resource)).length;
  }
  inspect(now: number, offset = 0, limit = 100, filter?: (resource: string) => boolean) {
    return Object.entries(this.state)
      .filter(([resource]) => !filter || filter(resource))
      .slice(offset, offset + Math.max(1, Math.min(100, limit)))
      .map(([resource, entry]) => ({
        resource,
        revision: entry.revision,
        phase: this.probeEligible(entry, now) ? "probe-eligible" : entry.phase,
        retryAt: entry.phase === "cooling" ? entry.retryAt : undefined,
      }));
  }
  /** 账号删除后清理属于该账号的冷却与探测状态，避免诊断计数永久虚高。 */
  forgetMatching(predicate: (resource: string) => boolean): void {
    for (const key of Object.keys(this.state)) {
      if (predicate(key)) delete this.state[key];
    }
  }
  clear(): void {
    for (const key of Object.keys(this.state)) delete this.state[key];
    this.permits.clear();
  }
}
