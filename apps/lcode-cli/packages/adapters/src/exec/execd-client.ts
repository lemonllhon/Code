import { ExecdChildGeneration } from "./execd-child-generation.js";
import { startClientManagedRun } from "./execd-client-managed-run.js";
import {
  buildExecdClientSnapshot,
  runClientTrimCache,
  runClientTryPark,
} from "./execd-client-park.js";
import {
  callExecdBatch,
  callExecdInvalidate,
  callExecdOutline,
  callExecdSearchSymbols,
  callExecdStats,
  callExecdVfsGlob,
  callExecdVfsGrep,
  type ExecdSearchSymbolsResponse,
  type ExecdUnaryTransport,
  type ExecdVfsGlobResponse,
  type ExecdVfsGrepResponse,
} from "./execd-client-rpc.js";
import type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdClientSnapshot,
  ExecdClientTransport,
  ExecdLifecycleEvent,
  ExecdLifecycleTier,
  ExecdOutlineResponse,
  ExecdRunParams,
  ExecdRunResponse,
  ExecdTrimCacheParams,
  ExecdTrimCacheResponse,
  ExecdTryParkOutcome,
  ManagedExecdRun,
} from "./execd-lifecycle.types.js";
import type {
  ExecdClientRequest,
  ExecdServerFrame,
  ExecdStatsSnapshot,
} from "./execd-protocol.types.js";

export type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdOutlineResponse,
  ExecdRunParams,
  ExecdRunResponse,
  ExecdSearchSymbolsResponse,
  ExecdVfsGlobResponse,
  ExecdVfsGrepResponse,
  ManagedExecdRun,
};
const MAX_CONSECUTIVE_BOOT_FAILURES = 3;
const FAST_REWAKE_WINDOW_MS = 5 * 60_000;
export interface ExecdClientOptions {
  onLifecycleEvent?: (event: ExecdLifecycleEvent) => void;
}

export class ExecdClient implements ExecdClientTransport {
  private currentGen: ExecdChildGeneration | undefined;
  private nextGenerationId = 0;
  private nextSeq = 1;
  private closed = false;
  private closingPromise: Promise<void> | undefined;
  private parkingPromise: Promise<ExecdTryParkOutcome> | undefined;
  private consecutiveBootFailures = 0;
  private tier: ExecdLifecycleTier = "cold";
  private inFlightRequests = 0;
  private activitySeq = 0;
  private lastDemandStartMonoMs: number | undefined;
  private lastDemandEndMonoMs: number | undefined;
  private lastParkedAtMonoMs: number | undefined;
  private fastRewakeCount = 0;
  private lastKnownVfsBytes = 0;
  private lastKnownCachedFiles = 0;
  private lastKnownCachedTrees = 0;
  private lastKnownCachedOutlines = 0;
  private readonly unaryTransport: ExecdUnaryTransport;

  constructor(
    private readonly binaryPath: string,
    private readonly spawnEnv: NodeJS.ProcessEnv,
    private readonly options: ExecdClientOptions = {},
  ) {
    this.unaryTransport = {
      isUnavailable: () => this.isUnavailableNow(),
      isRunning: () => this.isRunning(),
      nextId: (prefix) => this.nextId(prefix),
      registerPending: (id, entry) => {
        const gen = this.ensureGeneration();
        if (!gen) return false;
        gen.registerPending(id, entry);
        return true;
      },
      deletePending: (id) => this.currentGen?.deletePending(id),
      sendFrame: (frame) => this.sendFrame(frame),
    };
  }

  private isUnavailableNow(): boolean {
    return (
      this.closed ||
      Boolean(this.closingPromise) ||
      this.isCircuitOpen() ||
      Boolean(this.currentGen?.exitUnconfirmed)
    );
  }

  isRunning(): boolean {
    return this.currentGen !== undefined && this.currentGen.isRunning();
  }

  isCircuitOpen(): boolean {
    return this.consecutiveBootFailures >= MAX_CONSECUTIVE_BOOT_FAILURES;
  }

  inspectSnapshot(): ExecdClientSnapshot {
    return buildExecdClientSnapshot({
      gen: this.currentGen,
      nextGenerationId: this.nextGenerationId,
      parking: this.parkingPromise !== undefined,
      closing: this.closingPromise !== undefined,
      closed: this.closed,
      circuitOpen: this.isCircuitOpen(),
      tier: this.tier,
      inFlightRequests: this.inFlightRequests,
      activitySeq: this.activitySeq,
      lastDemandStartMonoMs: this.lastDemandStartMonoMs,
      lastDemandEndMonoMs: this.lastDemandEndMonoMs,
      lastParkedAtMonoMs: this.lastParkedAtMonoMs,
      fastRewakeCount: this.fastRewakeCount,
      lastKnownVfsBytes: this.lastKnownVfsBytes,
      lastKnownCachedFiles: this.lastKnownCachedFiles,
      lastKnownCachedTrees: this.lastKnownCachedTrees,
      lastKnownCachedOutlines: this.lastKnownCachedOutlines,
    });
  }

  private nextId(prefix: string): string {
    return `${prefix}_${this.nextSeq++}`;
  }

  private ensureGeneration(): ExecdChildGeneration | undefined {
    if (this.isUnavailableNow()) return undefined;
    if (this.currentGen) return this.currentGen.isRunning() ? this.currentGen : undefined;
    const spawned = ExecdChildGeneration.trySpawn({
      generation: ++this.nextGenerationId,
      binaryPath: this.binaryPath,
      spawnEnv: this.spawnEnv,
      onValidFrame: (frame) => this.observeFrame(frame),
      onExited: (exitedGen, healthy, intentional) => {
        if (!this.closed && !intentional && !healthy) this.consecutiveBootFailures += 1;
        if (this.currentGen === exitedGen) {
          this.currentGen = undefined;
          this.tier = "cold";
          this.resetCachedStats();
        }
      },
    });
    if (!spawned) {
      this.consecutiveBootFailures += 1;
      return undefined;
    }
    this.currentGen = spawned;
    this.tier = "active";
    const nowMono = performance.now();
    const isRewake = this.lastParkedAtMonoMs !== undefined;
    const parkedMs = isRewake ? Math.max(0, nowMono - this.lastParkedAtMonoMs!) : undefined;
    const fastRewake = parkedMs !== undefined && parkedMs <= FAST_REWAKE_WINDOW_MS;
    if (isRewake) this.fastRewakeCount = fastRewake ? Math.min(8, this.fastRewakeCount + 1) : 0;
    this.options.onLifecycleEvent?.({
      type: "spawned",
      generation: spawned.generation,
      pid: spawned.pid,
      isRewake,
      ...(parkedMs !== undefined ? { parkedDurationMs: Math.round(parkedMs) } : {}),
      fastRewake,
    });
    return spawned;
  }

  private observeFrame(frame: ExecdServerFrame): void {
    this.consecutiveBootFailures = 0;
    if (frame.event === "pong") this.lastKnownVfsBytes = frame.cache_bytes;
    else if (frame.event === "stats_completed") this.observeStats(frame.stats);
    else if (frame.event === "trim_cache_completed") {
      this.lastKnownVfsBytes = frame.remaining_file_bytes;
      if (typeof frame.remaining_files === "number")
        this.lastKnownCachedFiles = frame.remaining_files;
      this.lastKnownCachedTrees = frame.remaining_trees;
      this.lastKnownCachedOutlines = frame.remaining_outlines;
    }
  }

  private resetCachedStats(): void {
    this.lastKnownVfsBytes = 0;
    this.lastKnownCachedFiles = 0;
    this.lastKnownCachedTrees = 0;
    this.lastKnownCachedOutlines = 0;
  }

  private observeStats(stats: ExecdStatsSnapshot): void {
    this.lastKnownVfsBytes = stats.vfs_total_bytes;
    this.lastKnownCachedFiles = stats.vfs_cached_files;
    this.lastKnownCachedTrees = stats.vfs_cached_trees;
    this.lastKnownCachedOutlines = stats.vfs_cached_outlines;
  }

  private sendFrame(frame: ExecdClientRequest): boolean {
    const gen = this.ensureGeneration();
    return gen ? gen.sendFrame(frame) : false;
  }

  private beginDemand(): void {
    this.inFlightRequests += 1;
    this.activitySeq += 1;
    this.lastDemandStartMonoMs = performance.now();
    if (this.isRunning()) this.tier = "active";
  }

  private endDemand(): void {
    this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
    this.lastDemandEndMonoMs = performance.now();
  }

  private async waitForAdmission(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    while (this.parkingPromise) {
      const pendingPark = this.parkingPromise;
      if (!signal) await pendingPark.catch(() => undefined);
      else {
        const aborted = await new Promise<boolean>((resolve) => {
          const onAbort = () => resolve(true);
          signal.addEventListener("abort", onAbort, { once: true });
          void pendingPark.finally(() => {
            signal.removeEventListener("abort", onAbort);
            resolve(false);
          });
        });
        if (aborted || signal.aborted) return false;
      }
    }
    return !this.isUnavailableNow() && !signal?.aborted;
  }
  private async withDemand<T>(
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T | undefined> {
    if (!(await this.waitForAdmission(signal))) return undefined;
    this.beginDemand();
    try {
      return await fn();
    } finally {
      this.endDemand();
    }
  }
  async run(params: ExecdRunParams): Promise<ExecdRunResponse | undefined> {
    return await this.startManagedRun(params).completion;
  }

  startManagedRun(params: ExecdRunParams): ManagedExecdRun {
    return startClientManagedRun(
      {
        isUnavailableNow: () => this.isUnavailableNow(),
        isParking: () => this.parkingPromise !== undefined,
        waitForAdmission: (s) => this.waitForAdmission(s),
        ensureGeneration: () => this.ensureGeneration(),
        nextId: (p) => this.nextId(p),
        beginDemand: () => this.beginDemand(),
        endDemand: () => this.endDemand(),
      },
      params,
    );
  }

  batch(params: ExecdBatchParams): Promise<ExecdBatchResponse | undefined> {
    return this.withDemand(params.signal, () => callExecdBatch(this.unaryTransport, params));
  }

  async invalidate(paths: readonly string[]): Promise<void> {
    if (paths.length === 0 || this.closed || this.closingPromise) return;
    this.activitySeq += 1;
    if (this.parkingPromise) await this.parkingPromise.catch(() => undefined);
    if (!this.isRunning()) return;
    await callExecdInvalidate(this.unaryTransport, paths);
  }

  outline(
    request: { path: string; workspaceRoot?: string; maxSymbols?: number },
    signal?: AbortSignal,
  ) {
    return this.withDemand(signal, () => callExecdOutline(this.unaryTransport, request, signal));
  }

  searchSymbols(
    request: {
      path: string;
      query?: string;
      kind?: string;
      glob?: string;
      workspaceRoot?: string;
      maxSymbols?: number;
    },
    signal?: AbortSignal,
  ) {
    return this.withDemand(signal, () =>
      callExecdSearchSymbols(this.unaryTransport, request, signal),
    );
  }

  vfsGlob(
    request: { path: string; patterns: string[]; maxCandidates?: number },
    signal?: AbortSignal,
  ) {
    return this.withDemand(signal, () => callExecdVfsGlob(this.unaryTransport, request, signal));
  }

  vfsGrep(request: Parameters<ExecdClientTransport["vfsGrep"]>[0], signal?: AbortSignal) {
    return this.withDemand(signal, () => callExecdVfsGrep(this.unaryTransport, request, signal));
  }

  async stats(signal?: AbortSignal): Promise<ExecdStatsSnapshot | undefined> {
    if (!this.isRunning() || this.parkingPromise || this.closingPromise) return undefined;
    const s = await callExecdStats(this.unaryTransport, signal);
    if (s) this.observeStats(s);
    return s;
  }

  trimCache(
    trimParams: ExecdTrimCacheParams,
    signal?: AbortSignal,
  ): Promise<ExecdTrimCacheResponse | "unsupported" | undefined> {
    return runClientTrimCache({
      unaryTransport: this.unaryTransport,
      getCurrentGen: () => this.currentGen,
      canTrimNow: () => !this.parkingPromise && !this.closingPromise && this.inFlightRequests === 0,
      getActivitySeq: () => this.activitySeq,
      getInFlightRequests: () => this.inFlightRequests,
      setTier: (nextTier) => {
        this.tier = nextTier;
      },
      onLifecycleEvent: this.options.onLifecycleEvent,
      trimParams,
      signal,
    });
  }

  tryPark(expected?: {
    generation?: number;
    activitySeq?: number;
    stillEligible?: () => boolean;
  }): Promise<ExecdTryParkOutcome> {
    return runClientTryPark({
      unaryTransport: this.unaryTransport,
      getCurrentGen: () => this.currentGen,
      isBlocked: () => Boolean(this.closed || this.closingPromise || this.parkingPromise),
      getInFlightRequests: () => this.inFlightRequests,
      getActivitySeq: () => this.activitySeq,
      getLastDemandEndMonoMs: () => this.lastDemandEndMonoMs,
      setParkingPromise: (p) => {
        this.parkingPromise = p;
      },
      getParkingPromise: () => this.parkingPromise,
      nextId: (p) => this.nextId(p),
      onParked: (parkedGen, stats) => {
        if (stats) this.observeStats(stats);
        if (this.currentGen === parkedGen) this.currentGen = undefined;
        this.tier = "cold";
        this.lastParkedAtMonoMs = performance.now();
        this.resetCachedStats();
      },
      onLifecycleEvent: this.options.onLifecycleEvent,
      expected,
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.closingPromise) return await this.closingPromise;
    this.closingPromise = (async () => {
      if (this.parkingPromise) await this.parkingPromise.catch(() => undefined);
      const active = this.currentGen;
      if (!active) return;
      const report = await active.terminate("shutdown", (p) => this.nextId(p));
      if (report.exitUnconfirmed) {
        this.options.onLifecycleEvent?.({
          type: "exit_unconfirmed",
          generation: active.generation,
          pid: active.pid,
          phase: "close",
        });
      } else if (this.currentGen === active) {
        this.currentGen = undefined;
      }
    })();
    await this.closingPromise;
  }
}
