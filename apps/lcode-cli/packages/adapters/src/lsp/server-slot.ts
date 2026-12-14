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
} from "./batch-query.js";
import { LanguageConnection } from "./connection.js";
import { hasExternalGoReplace } from "./project-root.js";
import { initialize } from "./query-document.js";
import type { InstalledLspServer } from "./server.js";
import {
  buildBatchBaseReadRequest,
  buildSlotJobSignal,
  captureQueuedSourceSnapshot,
  enqueueBatchSlotJob,
  enqueueSingleSlotJob,
  flightKey,
  SLOT_LIMITS,
  type BatchSlotRunResult,
  type EvictReason,
  type SingleSlotRunResult,
  type SlotFlight,
  type SlotJob,
} from "./slot-context.js";
import { SlotFileChangeTracker } from "./workspace-watcher.js";

export { lspBusyError, lspUnavailableError, type EvictReason };

export class ServerSlot {
  private connection?: LanguageConnection;
  private capabilities: Record<string, unknown> = {};
  private version = 0;
  private generation = 0;
  private lastExplicitInvalidationGen = 0;
  private loadedGeneration = -1;
  private lastServerId?: string;
  private readonly stopped = new AbortController();
  private readonly queue: SlotJob[] = [];
  private readonly flights = new Map<string, SlotFlight>();
  private waiterCount = 0;
  private active?: Promise<void>;
  private idleTimer?: NodeJS.Timeout;
  private pressureTimer?: NodeJS.Timeout;
  private closing?: Promise<void>;
  private watcherFailed = false;
  private externalReplaceDetected = false;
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
      (reason) => this.invalidate(reason),
    );
  }

  get stoppedAccepting() {
    return this.stopped.signal.aborted;
  }

  get idle() {
    return !this.active && !this.closing;
  }

  invalidate(reason: "dependency_watch" | "shell" | "explicit" = "explicit") {
    this.generation++;
    if (reason === "explicit") this.lastExplicitInvalidationGen = this.generation;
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
    if (this.waiterCount >= SLOT_LIMITS.maxWaiting + 1) return Promise.reject(lspBusyError());
    const key = flightKey(request);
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
        ({ result, settledGeneration }) => {
          if (!finish()) return;
          if (this.isResultStale(generation, settledGeneration)) reject(lspChangedError());
          else {
            if (coalesced) onMeta?.({ serverId, reused: true, batchMode: "single" });
            resolve(structuredClone(result));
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
    if (
      this.waiterCount >= SLOT_LIMITS.maxWaiting + 1 ||
      this.queue.length >= SLOT_LIMITS.maxWaiting
    )
      return Promise.reject(lspBusyError());
    const signal = buildSlotJobSignal(this.stopped.signal, SLOT_LIMITS.toolMs, external);
    signal.throwIfAborted();
    this.prepareEnqueue();
    // 根因：reuse: false 在 finally disconnect("closed") 期间触发 invalidate 时，queryBatch 此前未做终态代次复核，会交付过期结果。
    // 修复依据：与单查对齐，在 prepareEnqueue 后捕获代次并在 disconnect 完成后的 resolve 阶段复核，过期即拒绝且不触发 onMeta。
    const generation = this.generation;
    const queuedSource = captureQueuedSourceSnapshot(
      Boolean(this.active),
      buildBatchBaseReadRequest(request),
      generation,
      () => this.generation,
      this.trustedRoot,
      signal,
    );
    this.waiterCount++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const release = () => {
        if (settled) return false;
        settled = true;
        this.waiterCount--;
        return true;
      };
      enqueueBatchSlotJob(
        this.queue,
        {
          request,
          serverId,
          signal,
          expectedGeneration: generation,
          queuedSource,
          resolve: ({ outcomes, meta, settledGeneration }) => {
            if (!release()) return;
            if (this.isResultStale(generation, settledGeneration)) reject(lspChangedError());
            else {
              onMeta?.(meta);
              resolve(outcomes);
            }
          },
          reject: (error) => {
            if (release()) reject(error);
          },
        },
        () => this.pump(),
      );
    });
  }

  private clearTimers() {
    clearTimeout(this.idleTimer);
    clearInterval(this.pressureTimer);
  }

  private prepareEnqueue() {
    this.clearTimers();
    if (this.idle && this.connection && this.underPressure()) this.invalidate();
  }

  private enqueueSingle(
    request: LspQuery,
    external: AbortSignal,
    serverId: string,
    onMeta?: (meta: LspQueryExecutionMeta) => void,
  ): Promise<SingleSlotRunResult> {
    if (this.queue.length >= SLOT_LIMITS.maxWaiting) return Promise.reject(lspBusyError());
    const signal = buildSlotJobSignal(this.stopped.signal, SLOT_LIMITS.toolMs, external);
    signal.throwIfAborted();
    this.prepareEnqueue();
    const expectedGeneration = this.generation;
    const queuedSource = captureQueuedSourceSnapshot(
      Boolean(this.active),
      request,
      expectedGeneration,
      () => this.generation,
      this.trustedRoot,
      signal,
    );
    return new Promise((resolve, reject) =>
      enqueueSingleSlotJob(
        this.queue,
        { request, serverId, signal, expectedGeneration, queuedSource, onMeta, resolve, reject },
        () => this.pump(),
      ),
    );
  }

  private scheduleIdle(delay: number) {
    // 逐段重设计时会累计事件循环延迟，压力检查不能推迟原来的空闲截止时间。
    this.idleTimer = setTimeout(() => this.evict("idle"), delay).unref();
    this.pressureTimer = setInterval(() => {
      if (this.idle && this.underPressure()) this.evict("pressure");
    }, SLOT_LIMITS.pressureCheckMs).unref();
  }

  private pump() {
    if (this.active || this.stopped.signal.aborted) return;
    const job = this.queue.shift();
    if (!job) {
      this.lastUsed = performance.now();
      if (!this.connection) this.evict("closed");
      else if (this.underPressure()) this.evict("pressure");
      else this.scheduleIdle(this.server.heavy ? SLOT_LIMITS.heavyIdleMs : SLOT_LIMITS.idleMs);
      return;
    }
    job.signal.removeEventListener("abort", job.abort);
    // 未开启复用或工作区监视器未能挂载的服务在每次查询后释放，防止返回过期依赖状态。
    const ctx = this.createBatchContext();
    const execution = job.kind === "batch" ? runBatchOnSlot(ctx, job) : runSingleOnSlot(ctx, job);
    this.active = execution
      .finally(async () => {
        if (this.shouldDisconnectAfterRun()) await this.disconnect("closed");
      })
      .finally(() => {
        this.active = undefined;
        this.pump();
      })
      .then(
        (value) => {
          if (job.kind === "batch") job.resolve(value as BatchSlotRunResult);
          else job.resolve(value as SingleSlotRunResult);
        },
        (error) => job.reject(error),
      );
  }

  private isResultStale(expectedGen: number, settledGen: number) {
    return settledGen !== this.generation || this.lastExplicitInvalidationGen > expectedGen;
  }

  private createBatchContext() {
    return {
      server: this.server,
      trustedRoot: this.trustedRoot,
      getGeneration: () => this.generation,
      isOnlySoftInvalidation: (since: number) =>
        this.generation > since && this.lastExplicitInvalidationGen <= since,
      getLoadedGeneration: () => this.loadedGeneration,
      hasConnection: () => Boolean(this.connection),
      hasConnectionFailure: () => Boolean(this.connection?.failure),
      getCapabilities: () => this.capabilities,
      nextVersion: () => ++this.version,
      ensureConnection: this.ensureConnection.bind(this),
      flushWatchedChanges: (c: LanguageConnection, u: string, s: AbortSignal) =>
        this.changes.flush(c, s, u),
      shouldDisconnectAfterRun: () => this.shouldDisconnectAfterRun(),
      disconnect: this.disconnect.bind(this),
    };
  }

  private shouldDisconnectAfterRun() {
    return this.server.reuse === false || this.watcherFailed || this.externalReplaceDetected;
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
      // 根因：gopls 在子模块目录 app/ 启动时，此前监视器仅覆盖 app/，导致同授权工作区内 replace => ../lib 的兄弟模块改动被漏监。
      // 修复依据：启动根与监视根（sourceRoot 授权根）解耦；越出授权根的外部本地 replace 保守关闭复用。
      this.externalReplaceDetected =
        this.server.projectRootMode === "go" &&
        (await hasExternalGoReplace(connectionRoot, sourceRoot));
      await this.changes.prepareForNewConnection(sourceRoot, signal);
      this.watcherFailed =
        Boolean(this.server.watchMode) && !this.changes.startWatching(sourceRoot);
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
        reuse: !this.shouldDisconnectAfterRun(),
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
    this.externalReplaceDetected = false;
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
    this.clearTimers();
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
