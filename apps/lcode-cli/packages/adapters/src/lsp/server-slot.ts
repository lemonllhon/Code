import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspConnectionObserver,
  LspLifecycleObserver,
  LspQuery,
  LspQueryExecutionMeta,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import {
  lspBusyError,
  lspChangedError,
  lspUnavailableError,
  runBatchOnSlot,
  runSingleOnSlot,
  type BatchJob,
  type BatchSlotRunResult,
  type EvictReason,
  type SingleJob,
  type SlotJob,
} from "./batch-query.js";
import { LanguageConnection } from "./connection.js";
import { initialize } from "./query-document.js";
import type { InstalledLspServer } from "./server.js";
import { SlotFileChangeTracker } from "./workspace-watcher.js";

export { lspBusyError, lspUnavailableError, type EvictReason };

const MAX_WAITING = 8;
const IDLE_MS = 300_000;
const HEAVY_IDLE_MS = 120_000;
const PRESSURE_CHECK_MS = 30_000;
const TOOL_MS = 60_000;

type Flight = { controller: AbortController; promise: Promise<LspResult>; waiters: number };

export class ServerSlot {
  private connection?: LanguageConnection;
  private capabilities: Record<string, unknown> = {};
  private version = 0;
  private generation = 0;
  private loadedGeneration = -1;
  private lastServerId?: string;
  private readonly stopped = new AbortController();
  private readonly queue: SlotJob[] = [];
  private readonly flights = new Map<string, Flight>();
  private waiterCount = 0;
  private active?: Promise<void>;
  private idleTimer?: NodeJS.Timeout;
  private pressureTimer?: NodeJS.Timeout;
  private closing?: Promise<void>;
  private watcherFailed = false;
  private readonly changes: SlotFileChangeTracker;
  lastUsed = performance.now();

  constructor(
    readonly server: InstalledLspServer,
    readonly root: string,
    readonly serverRoot: string,
    readonly trustedRoot: string | undefined,
    private readonly evict: (reason: EvictReason) => void,
    private readonly underPressure: () => boolean,
    private readonly onLspConnection?: LspConnectionObserver,
    private readonly onStderr?: (serverId: string, code: string, stderr: string) => void,
    private readonly onLifecycleEvent?: LspLifecycleObserver,
  ) {
    this.changes = new SlotFileChangeTracker(
      server,
      root,
      serverRoot,
      () => Boolean(this.active),
      () => this.invalidate(),
    );
  }

  get stoppedAccepting() {
    return this.stopped.signal.aborted;
  }

  get idle() {
    return !this.active && !this.closing;
  }

  invalidate() {
    this.generation++;
    this.flights.clear();
  }

  notifyFilesChanged(paths: readonly string[]) {
    return this.changes.notifyFilesChanged(paths, Boolean(this.connection));
  }

  query(
    request: LspQuery,
    external?: AbortSignal,
    serverId = this.server.id,
    onMeta?: (meta: LspQueryExecutionMeta) => void,
  ): Promise<LspResult> {
    external?.throwIfAborted();
    if (this.waiterCount >= MAX_WAITING + 1) return Promise.reject(lspBusyError());
    const key = JSON.stringify([
      request.filePath,
      request.operation,
      request.position.line,
      request.position.character,
      request.explicitCharacter ?? null,
      request.query,
      request.symbolName,
    ]);
    let flight = this.flights.get(key);
    const coalesced = Boolean(flight);
    if (!flight) {
      const controller = new AbortController();
      const promise = this.enqueueSingle(request, controller.signal, serverId, onMeta);
      flight = { controller, promise, waiters: 0 };
      this.flights.set(key, flight);
    }
    const active = flight;
    active.waiters++;
    this.waiterCount++;
    const generation = this.generation;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return false;
        done = true;
        external?.removeEventListener("abort", abort);
        this.waiterCount--;
        if (--active.waiters === 0 && this.flights.get(key) === active) this.flights.delete(key);
        return true;
      };
      const abort = () => {
        if (!finish()) return;
        if (!active.waiters) active.controller.abort(external?.reason);
        reject(external?.reason);
      };
      external?.addEventListener("abort", abort, { once: true });
      active.promise.then(
        (output) => {
          if (!finish()) return;
          if (generation !== this.generation) reject(lspChangedError());
          else {
            if (coalesced) onMeta?.({ serverId, reused: true, batchMode: "single" });
            resolve(structuredClone(output));
          }
        },
        (error) => {
          if (finish()) reject(error);
        },
      );
    });
  }

  queryBatch(
    request: LspBatchQuery,
    external?: AbortSignal,
    serverId = this.server.id,
    onMeta?: (meta: LspQueryExecutionMeta) => void,
  ): Promise<LspBatchItemOutcome[]> {
    external?.throwIfAborted();
    if (this.waiterCount >= MAX_WAITING + 1 || this.queue.length >= MAX_WAITING)
      return Promise.reject(lspBusyError());
    const signal = this.buildJobSignal(external);
    signal.throwIfAborted();
    this.prepareEnqueue();
    // 根因：reuse: false 在 finally disconnect("closed") 期间触发 invalidate 时，queryBatch 此前未做终态代次复核，会交付过期结果。
    // 修复依据：与单查对齐，在 prepareEnqueue 后捕获代次并在 disconnect 完成后的 resolve 阶段复核，过期即拒绝且不触发 onMeta。
    const generation = this.generation;
    this.waiterCount++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        this.waiterCount--;
        return true;
      };
      const job: BatchJob = {
        kind: "batch",
        request,
        serverId,
        signal,
        expectedGeneration: generation,
        resolve: ({ outcomes, meta }) => {
          if (!release()) return;
          if (generation !== this.generation) reject(lspChangedError());
          else {
            onMeta?.(meta);
            resolve(outcomes);
          }
        },
        reject: (error) => {
          if (release()) reject(error);
        },
        abort: () => {
          const at = this.queue.indexOf(job);
          if (at !== -1) this.queue.splice(at, 1);
          if (release()) reject(signal.reason);
        },
      };
      signal.addEventListener("abort", job.abort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  private buildJobSignal(external?: AbortSignal) {
    const signals = [this.stopped.signal, AbortSignal.timeout(TOOL_MS)];
    if (external) signals.push(external);
    return AbortSignal.any(signals);
  }

  private prepareEnqueue() {
    clearTimeout(this.idleTimer);
    clearInterval(this.pressureTimer);
    if (this.idle && this.connection && this.underPressure()) this.invalidate();
  }

  private enqueueSingle(
    request: LspQuery,
    external: AbortSignal,
    serverId: string,
    onMeta?: (meta: LspQueryExecutionMeta) => void,
  ): Promise<LspResult> {
    if (this.queue.length >= MAX_WAITING) return Promise.reject(lspBusyError());
    const signal = this.buildJobSignal(external);
    signal.throwIfAborted();
    this.prepareEnqueue();
    return new Promise((resolve, reject) => {
      const job: SingleJob = {
        kind: "single",
        request,
        serverId,
        signal,
        onMeta,
        resolve,
        reject,
        abort: () => {
          const at = this.queue.indexOf(job);
          if (at !== -1) this.queue.splice(at, 1);
          reject(signal.reason);
        },
      };
      signal.addEventListener("abort", job.abort, { once: true });
      this.queue.push(job);
      this.pump();
    });
  }

  private scheduleIdle(delay: number) {
    // 逐段重设计时会累计事件循环延迟，压力检查不能推迟原来的空闲截止时间。
    this.idleTimer = setTimeout(() => this.evict("idle"), delay).unref();
    this.pressureTimer = setInterval(() => {
      if (this.idle && this.underPressure()) this.evict("pressure");
    }, PRESSURE_CHECK_MS).unref();
  }

  private pump() {
    if (this.active || this.stopped.signal.aborted) return;
    const job = this.queue.shift();
    if (!job) {
      this.lastUsed = performance.now();
      if (!this.connection) this.evict("closed");
      else if (this.underPressure()) this.evict("pressure");
      else this.scheduleIdle(this.server.heavy ? HEAVY_IDLE_MS : IDLE_MS);
      return;
    }
    job.signal.removeEventListener("abort", job.abort);
    // 未开启复用或工作区监视器未能挂载的服务在每次查询后释放，防止返回过期依赖状态。
    const execution =
      job.kind === "batch"
        ? runBatchOnSlot(this.batchContext(), job)
        : runSingleOnSlot(this.batchContext(), job);
    this.active = execution
      .finally(async () => {
        if (this.server.reuse === false || this.watcherFailed) await this.disconnect("closed");
      })
      .finally(() => {
        this.active = undefined;
        this.pump();
      })
      .then(
        (value) => {
          if (job.kind === "batch") job.resolve(value as BatchSlotRunResult);
          else job.resolve(value as LspResult);
        },
        (error) => job.reject(error),
      );
  }

  private batchContext() {
    return {
      server: this.server,
      trustedRoot: this.trustedRoot,
      getGeneration: () => this.generation,
      getLoadedGeneration: () => this.loadedGeneration,
      hasConnection: () => Boolean(this.connection),
      hasConnectionFailure: () => Boolean(this.connection?.failure),
      getCapabilities: () => this.capabilities,
      nextVersion: () => ++this.version,
      ensureConnection: this.ensureConnection.bind(this),
      flushWatchedChanges: (
        connection: LanguageConnection,
        activeTargetUri: string,
        signal: AbortSignal,
      ) => this.changes.flush(connection, signal, activeTargetUri),
      shouldDisconnectAfterRun: () => this.server.reuse === false || this.watcherFailed,
      disconnect: this.disconnect.bind(this),
    };
  }

  private async ensureConnection(
    sourceRoot: string,
    generation: number,
    serverId: string,
    workspaceIdentity: string | undefined,
    remoteSessionId: string | undefined,
    signal: AbortSignal,
  ): Promise<LanguageConnection> {
    if (!this.connection) {
      const connectionRoot = this.server.projectRootMode ? this.serverRoot : sourceRoot;
      await this.changes.prepareForNewConnection(connectionRoot, signal);
      this.watcherFailed =
        Boolean(this.server.watchMode) && !this.changes.startWatching(connectionRoot);
      const initStartedAt = performance.now();
      this.connection = await LanguageConnection.start(
        this.server,
        connectionRoot,
        signal,
        (sid, code, stderr) => {
          this.onStderr?.(sid, code, stderr);
          this.onLifecycleEvent?.({ type: "stderr", serverId: sid, code, stderr });
        },
      );
      this.capabilities = await initialize(this.connection, signal, this.server);
      this.loadedGeneration = generation;
      this.lastServerId = serverId;
      this.onLifecycleEvent?.({
        type: "started",
        serverId,
        initDurationMs: Math.max(0, Math.round(performance.now() - initStartedAt)),
        reuse: this.server.reuse !== false && !this.watcherFailed,
      });
    }
    signal.throwIfAborted();
    if (generation !== this.generation) throw lspChangedError();
    if (this.connection.failure) throw this.connection.failure;
    const identity = workspaceIdentity?.trim() || undefined;
    const regKey = JSON.stringify([serverId, identity, remoteSessionId]);
    this.connection.registerServer(regKey, () =>
      this.onLspConnection?.({
        root: sourceRoot,
        serverId,
        workspaceIdentity: identity,
        remoteSessionId,
      }),
    );
    return this.connection;
  }

  private async disconnect(reason?: EvictReason) {
    this.changes.stop();
    this.watcherFailed = false;
    const hadConnection = Boolean(this.connection);
    this.loadedGeneration = -1;
    await this.connection?.close();
    this.connection = undefined;
    if (hadConnection && reason) {
      this.onLifecycleEvent?.({
        type: "evicted",
        serverId: this.lastServerId ?? this.server.id,
        reason,
      });
    }
  }

  close(reason: EvictReason = "closed") {
    clearTimeout(this.idleTimer);
    clearInterval(this.pressureTimer);
    this.stopped.abort(lspUnavailableError());
    this.closing ??= Promise.resolve(this.active)
      .then(() => this.disconnect(reason))
      .catch((error) => {
        this.closing = undefined;
        throw error;
      });
    return this.closing;
  }
}
