import { isDeepStrictEqual } from "node:util";
import type { RuntimeMessageEntry } from "../agent/message-history.js";

export interface CandidateIdentity {
  branch: number;
  model: string;
  entries: readonly RuntimeMessageEntry[];
}
const CANDIDATE_COOLDOWN_MS = 5 * 60_000;

/** One runtime-owned slot, not an independent scheduler or accepted-history owner. */
export class BackgroundCompactCandidate<T> {
  private pending?: {
    identity: CandidateIdentity;
    controller: AbortController;
    value?: T;
    ready: boolean;
  };
  private lastStartedAt?: number;
  private deferred = false;
  get state(): "idle" | "pending" | "ready" {
    return this.pending ? (this.pending.ready ? "ready" : "pending") : "idle";
  }
  isCoolingDown(now = Date.now()): boolean {
    return this.lastStartedAt !== undefined && now - this.lastStartedAt < CANDIDATE_COOLDOWN_MS;
  }
  restore(identity: CandidateIdentity, value: T): void {
    if (this.pending) return;
    this.pending = { identity, controller: new AbortController(), value, ready: true };
  }
  start(
    identity: CandidateIdentity,
    run: (signal: AbortSignal) => Promise<T>,
    now = Date.now(),
  ): Promise<void> | undefined {
    if (this.pending || this.isCoolingDown(now)) return;
    this.lastStartedAt = now;
    const pending = {
      identity,
      controller: new AbortController(),
      ready: false,
      value: undefined as T | undefined,
    };
    this.pending = pending;
    return run(pending.controller.signal).then(
      (value) => {
        if (this.pending === pending && !pending.controller.signal.aborted) {
          pending.value = value;
          pending.ready = true;
        }
      },
      (error) => {
        if (this.pending === pending) this.pending = undefined;
        if (!pending.controller.signal.aborted) throw error;
      },
    );
  }
  cancelPending(options?: { keepCooldown?: boolean }): boolean {
    if (!this.pending || this.pending.ready) return false;
    this.pending.controller.abort();
    this.pending = undefined;
    if (options?.keepCooldown === true) {
      // 原因：轮中并发/限流竞争触发的让路必须保留 5 分钟冷却期，防止下一步工具调用立刻重启后台压缩再次撞限流。
      return true;
    }
    // 根因：cancelPending 是前台开始/抢占时的主动让路而非失败或已消费完成；
    // 保留 lastStartedAt 会导致 5 分钟内的 mid_turn 后台预压缩被误判冷却并退化为前台同步阻塞。
    this.lastStartedAt = undefined;
    this.deferred = true;
    return true;
  }
  consumeDeferral(): boolean {
    const result = this.deferred;
    this.deferred = false;
    return result;
  }
  take(
    identity: CandidateIdentity,
  ): { value: T; appended: readonly RuntimeMessageEntry[] } | undefined {
    const pending = this.pending;
    if (!pending?.ready) return;
    this.pending = undefined;
    const original = pending.identity;
    if (
      identity.branch !== original.branch ||
      identity.model !== original.model ||
      identity.entries.length < original.entries.length
    )
      return;
    // Entries are immutable; equal string payloads share their existing storage. No whole-history JSON serialization.
    if (!original.entries.every((entry, index) => equalEntry(entry, identity.entries[index]!)))
      return;
    return { value: pending.value!, appended: identity.entries.slice(original.entries.length) };
  }
  dispose(): void {
    this.pending?.controller.abort();
    this.pending = undefined;
    this.deferred = false;
  }
}

function equalEntry(a: RuntimeMessageEntry, b: RuntimeMessageEntry): boolean {
  if (a === b) return true;
  if (a.kind === "attachment" || b.kind === "attachment")
    return (
      a.kind === b.kind &&
      a.kind === "attachment" &&
      b.kind === "attachment" &&
      a.content === b.content &&
      isDeepStrictEqual(a.metadata, b.metadata)
    );
  return (
    isDeepStrictEqual(a.message, b.message) &&
    isDeepStrictEqual(a.metadata, b.metadata) &&
    a.queryScope === b.queryScope
  );
}
