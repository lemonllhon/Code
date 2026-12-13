import type {
  ExecdLeasePool,
  ExecdLifecycleEvent,
  ExecdLifecycleOwnerKind,
  ExecdTrackedChildProcess,
  ManagedExecdHandle,
} from "@lcode/adapters/exec";
import type { Logger } from "@lcode/contracts";
import { readRuntimeMemorySnapshot } from "@lcode/shared/node";
import {
  computeEffectiveParkThresholdMs,
  L1_SOFT_TRIM_BYTES,
  logExecdLifecycleEvent,
  REJECT_COOLDOWN_TICKS,
  resolveBaseThresholds,
  resolveExecdPressureLevel,
  RESUME_GRACE_DURATION_MS,
  SAMPLER_DRIFT_THRESHOLD_MS,
  type ExecdGovernanceMode,
  type ExecdPressureLevel,
  type RuntimeMemorySnapshot,
} from "./execd-lifecycle-policy.js";

export { resolveExecdPressureLevel, type ExecdGovernanceMode, type ExecdPressureLevel };

export interface ExecdLifecycleGovernorOptions {
  mode?: ExecdGovernanceMode;
  leasePool?: ExecdLeasePool;
  nowMono?: () => number;
  nowWall?: () => number;
  readMemorySnapshot?: () => Promise<RuntimeMemorySnapshot>;
  canEvaluate?: () => boolean;
  logger?: Logger;
}

export interface ExecdGovernorTickSummary {
  skipped: boolean;
  pressureLevel: ExecdPressureLevel;
  inResumeGrace: boolean;
  evaluatedHandles: number;
  trimCount: number;
  quiesceCount: number;
  parkCount: number;
  rejectedCount: number;
}

const STATS_REFRESH_TIMEOUT_MS = 250;

function emptyTickSummary(skipped: boolean, inResumeGrace: boolean): ExecdGovernorTickSummary {
  return {
    skipped,
    pressureLevel: "normal",
    inResumeGrace,
    evaluatedHandles: 0,
    trimCount: 0,
    quiesceCount: 0,
    parkCount: 0,
    rejectedCount: 0,
  };
}

/**
 * 进程级 `lcode-execd` 弹性动态回收治理器：
 * 融合宿主机/cgroup 可用内存压力、睡眠唤醒时钟漂移宽限、缓存重建价值加权与早唤醒指数退避，
 * 按 L0 Active -> L1 Soft-Trim -> L2 Quiesce -> L3 Atomic TryPark 调度全部受管句柄。
 */
export class ExecdLifecycleGovernor {
  private mode: ExecdGovernanceMode;
  private readonly leasePool?: ExecdLeasePool;
  private readonly nowMono: () => number;
  private readonly nowWall: () => number;
  private readonly readMemorySnapshot: () => Promise<RuntimeMemorySnapshot>;
  private readonly canEvaluate?: () => boolean;
  private readonly logger?: Logger;
  private readonly standaloneHandles = new Map<string, ManagedExecdHandle>();
  private readonly rejectCooldownTicks = new Map<string, number>();
  // 根因：ExecdClient 仅在 pong/stats/trim_cache 帧更新 lastKnownVfsBytes，活跃期不拉取 stats 会导致压力判定与缓存热度长期为 0。
  // 修复依据：记录每桶已同步的 (generation, activitySeq)，仅对发生过新活动的运行态句柄以有界超时轻量刷新 stats，绝不唤醒冷态进程。
  private readonly lastStatsRefreshedKey = new Map<string, string>();
  private evaluating = false;
  private lastTickWallMs: number | undefined;
  private resumeGraceUntilMonoMs = 0;
  private trimActions = 0;
  private quiesceActions = 0;
  private parkActions = 0;
  private parkRejected = 0;

  constructor(options: ExecdLifecycleGovernorOptions = {}) {
    this.mode = options.mode ?? "full";
    this.leasePool = options.leasePool;
    this.nowMono = options.nowMono ?? (() => performance.now());
    this.nowWall = options.nowWall ?? (() => Date.now());
    this.readMemorySnapshot = options.readMemorySnapshot ?? (() => readRuntimeMemorySnapshot());
    this.canEvaluate = options.canEvaluate;
    this.logger = options.logger;
  }

  setMode(mode: ExecdGovernanceMode): void {
    this.mode = mode;
  }

  registerHandle(handle: ManagedExecdHandle): () => void {
    this.standaloneHandles.set(handle.handleId, handle);
    return () => {
      if (this.standaloneHandles.get(handle.handleId) === handle) {
        this.standaloneHandles.delete(handle.handleId);
        this.rejectCooldownTicks.delete(handle.handleId);
        this.lastStatsRefreshedKey.delete(handle.handleId);
      }
    };
  }

  recordLifecycleEvent(
    event: ExecdLifecycleEvent & {
      bucketId: string;
      workspaceKey: string;
      ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
      ownerId: string;
    },
  ): void {
    logExecdLifecycleEvent(this.logger, event);
  }

  private collectAllHandles(): ManagedExecdHandle[] {
    const pooled = this.leasePool?.listManagedHandles() ?? [];
    if (this.standaloneHandles.size === 0) return pooled;
    return [...pooled, ...this.standaloneHandles.values()];
  }

  listLiveProcesses(): ExecdTrackedChildProcess[] {
    const out = [...(this.leasePool?.listLiveProcesses() ?? [])];
    for (const handle of this.standaloneHandles.values()) {
      const snap = handle.inspectSnapshot();
      if (!snap.running || !snap.pid) continue;
      out.push({
        pid: snap.pid,
        bucketId: handle.handleId,
        workspaceKey: handle.workspaceKey,
        ownerKind: handle.ownerKind,
        ownerId: handle.ownerId,
        generation: snap.generation,
        lifecycleState: snap.parking ? "parking" : snap.tier === "cold" ? "active" : snap.tier,
        leaseCount: handle.leaseCount(),
        vfsBytes: snap.lastKnownVfsBytes,
      });
    }
    return out;
  }

  collectMemoryDiagnostics(): Record<string, number> {
    const handles = this.collectAllHandles();
    let live = 0;
    let trimmed = 0;
    let quiesced = 0;
    let vfsBytes = 0;
    let fastRewakes = 0;
    for (const handle of handles) {
      const snap = handle.inspectSnapshot();
      fastRewakes += snap.fastRewakeCount;
      if (!snap.running) continue;
      live += 1;
      vfsBytes += snap.lastKnownVfsBytes;
      if (snap.tier === "trimmed") trimmed += 1;
      else if (snap.tier === "quiesced") quiesced += 1;
    }
    return {
      "execd.buckets": handles.length,
      "execd.live": live,
      "execd.trimmed": trimmed,
      "execd.quiesced": quiesced,
      "execd.lastKnownVfsBytes": vfsBytes,
      "execd.trimActions": this.trimActions,
      "execd.quiesceActions": this.quiesceActions,
      "execd.parkActions": this.parkActions,
      "execd.parkRejected": this.parkRejected,
      "execd.fastRewakes": fastRewakes,
    };
  }

  async evaluateTick(): Promise<ExecdGovernorTickSummary> {
    const wallNow = this.nowWall();
    const monoNow = this.nowMono();
    if (
      this.lastTickWallMs !== undefined &&
      wallNow - this.lastTickWallMs > SAMPLER_DRIFT_THRESHOLD_MS
    ) {
      this.resumeGraceUntilMonoMs = monoNow + RESUME_GRACE_DURATION_MS;
    }
    this.lastTickWallMs = wallNow;
    const inResumeGrace = monoNow < this.resumeGraceUntilMonoMs;
    if (this.mode === "off" || this.evaluating || this.canEvaluate?.() === false) {
      return emptyTickSummary(true, inResumeGrace);
    }

    this.evaluating = true;
    try {
      const handles = this.collectAllHandles();
      const activeIds = new Set(handles.map((h) => h.handleId));
      for (const id of this.rejectCooldownTicks.keys()) {
        if (!activeIds.has(id)) this.rejectCooldownTicks.delete(id);
      }
      for (const id of this.lastStatsRefreshedKey.keys()) {
        if (!activeIds.has(id)) this.lastStatsRefreshedKey.delete(id);
      }
      const isLiveSnap = (snap: ReturnType<ManagedExecdHandle["inspectSnapshot"]>) =>
        snap.running && !snap.closing && !snap.closed && !snap.exitUnconfirmed;
      let liveItems = handles
        .map((handle) => ({ handle, snap: handle.inspectSnapshot() }))
        .filter(({ snap }) => isLiveSnap(snap));
      if (liveItems.length === 0) return emptyTickSummary(false, inResumeGrace);

      const toRefresh = liveItems.filter(({ handle, snap }) => {
        if (!handle.refreshStats || snap.parking) return false;
        const key = `${snap.generation}:${snap.activitySeq}`;
        return this.lastStatsRefreshedKey.get(handle.handleId) !== key;
      });
      if (toRefresh.length > 0) {
        await Promise.allSettled(
          toRefresh.map(async ({ handle, snap }) => {
            const key = `${snap.generation}:${snap.activitySeq}`;
            await handle.refreshStats?.(AbortSignal.timeout(STATS_REFRESH_TIMEOUT_MS));
            if (isLiveSnap(handle.inspectSnapshot())) {
              this.lastStatsRefreshedKey.set(handle.handleId, key);
            }
          }),
        );
        liveItems = liveItems
          .map(({ handle }) => ({ handle, snap: handle.inspectSnapshot() }))
          .filter(({ snap }) => isLiveSnap(snap));
        if (liveItems.length === 0) return emptyTickSummary(false, inResumeGrace);
      }

      const totalVfsBytes = liveItems.reduce((sum, item) => sum + item.snap.lastKnownVfsBytes, 0);
      const memory = await this.readMemorySnapshot().catch(() => undefined);
      const pressureLevel = resolveExecdPressureLevel({
        memory,
        liveCount: liveItems.length,
        totalVfsBytes,
      });
      if (this.mode === "observe") {
        return {
          ...emptyTickSummary(false, inResumeGrace),
          pressureLevel,
          evaluatedHandles: liveItems.length,
        };
      }

      let mruHandleId: string | undefined;
      let mruStamp = -Infinity;
      for (const { handle, snap } of liveItems) {
        const busy = snap.inFlightRequests > 0 || handle.hasUnsettledWork();
        const stamp = busy
          ? Infinity
          : (snap.lastDemandEndMonoMs ?? snap.lastDemandStartMonoMs ?? -1);
        if (stamp > mruStamp) {
          mruStamp = stamp;
          mruHandleId = handle.handleId;
        }
      }

      const maxTrims =
        pressureLevel === "critical" ? Infinity : pressureLevel === "elevated" ? 4 : 2;
      const maxParks =
        this.mode === "trim-only"
          ? 0
          : pressureLevel === "critical"
            ? 4
            : pressureLevel === "elevated"
              ? 2
              : 1;

      const candidates = liveItems
        .map(({ handle, snap }) => {
          const prevCooldown = this.rejectCooldownTicks.get(handle.handleId) ?? 0;
          if (prevCooldown > 0) {
            if (prevCooldown <= 1) this.rejectCooldownTicks.delete(handle.handleId);
            else this.rejectCooldownTicks.set(handle.handleId, prevCooldown - 1);
          }
          const base = resolveBaseThresholds(pressureLevel, handle.handleId === mruHandleId);
          const effectiveParkMs = computeEffectiveParkThresholdMs({
            baseParkMs: base.t3ParkMs,
            ownerKind: handle.ownerKind,
            cachedFiles: snap.lastKnownCachedFiles,
            cachedOutlines: snap.lastKnownCachedOutlines,
            fastRewakeCount: snap.fastRewakeCount,
          });
          const idleMs =
            snap.lastDemandEndMonoMs !== undefined
              ? Math.max(0, monoNow - snap.lastDemandEndMonoMs)
              : 0;
          return {
            handle,
            snap,
            base,
            effectiveParkMs,
            idleMs,
            cooldown: prevCooldown,
            score: idleMs / Math.max(1, effectiveParkMs),
          };
        })
        .filter(
          (c) =>
            c.snap.lastDemandEndMonoMs !== undefined &&
            !c.snap.parking &&
            c.snap.inFlightRequests === 0 &&
            !c.handle.hasUnsettledWork(),
        )
        .sort((a, b) => b.score - a.score || b.idleMs - a.idleMs);

      let trimCount = 0;
      let quiesceCount = 0;
      let parkCount = 0;
      let rejectedCount = 0;

      for (const c of candidates) {
        const isProtected = c.handle.isProtected();
        if (
          maxParks > 0 &&
          parkCount < maxParks &&
          !inResumeGrace &&
          !isProtected &&
          c.cooldown === 0 &&
          c.snap.supportsTryPark !== false &&
          c.idleMs >= c.effectiveParkMs
        ) {
          const outcome = await c.handle.tryPark({
            generation: c.snap.generation,
            activitySeq: c.snap.activitySeq,
          });
          if (outcome.status === "parked" && !outcome.exitUnconfirmed) {
            parkCount += 1;
            this.parkActions += 1;
            continue;
          }
          if (outcome.status === "rejected") {
            rejectedCount += 1;
            this.parkRejected += 1;
            this.rejectCooldownTicks.set(c.handle.handleId, REJECT_COOLDOWN_TICKS);
          }
        }
        if (
          trimCount + quiesceCount < maxTrims &&
          !inResumeGrace &&
          !isProtected &&
          c.snap.supportsTrimCache !== false &&
          c.snap.tier !== "quiesced" &&
          c.idleMs >= c.base.t2QuiesceMs
        ) {
          const res = await c.handle.trimCache({
            targetFileBytes: 0,
            dropTrees: true,
            dropOutlines: false,
            stopWatchers: true,
          });
          if (res && res !== "unsupported") {
            quiesceCount += 1;
            this.quiesceActions += 1;
          }
          continue;
        }
        if (
          trimCount + quiesceCount < maxTrims &&
          (!inResumeGrace || pressureLevel === "critical") &&
          c.snap.supportsTrimCache !== false &&
          c.snap.tier === "active" &&
          c.idleMs >= c.base.t1SoftTrimMs
        ) {
          const res = await c.handle.trimCache({
            targetFileBytes: pressureLevel === "critical" ? 0 : L1_SOFT_TRIM_BYTES,
            dropTrees: false,
            dropOutlines: false,
            stopWatchers: false,
          });
          if (res && res !== "unsupported") {
            trimCount += 1;
            this.trimActions += 1;
          }
        }
      }
      return {
        skipped: false,
        pressureLevel,
        inResumeGrace,
        evaluatedHandles: liveItems.length,
        trimCount,
        quiesceCount,
        parkCount,
        rejectedCount,
      };
    } finally {
      this.evaluating = false;
    }
  }
}
