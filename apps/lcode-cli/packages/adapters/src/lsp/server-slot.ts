import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspConnectionObserver,
  LspLifecycleObserver,
  LspQuery,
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
import { prepareRustServer } from "./cargo-workspace.js";
import { hasExternalGoReplace, resolveServerProjectRoot } from "./project-root.js";
import { initialize } from "./query-document.js";
import type { InstalledLspServer } from "./server.js";
import {
  buildBatchBaseReadRequest,
  buildSlotJobSignal,
  captureQueuedSourceSnapshot,
  enqueueBatchSlotJob,
  enqueueSingleSlotJob,
  flightKey,
  joinSlotFlight,
  SLOT_LIMITS,
  type BatchSlotRunResult,
  type EvictReason,
  type SingleSlotRunResult,
  type SlotCompletion,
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
    private readonly hasActiveWrites?: (root: string) => boolean,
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
    onSettled?: (completion: SlotCompletion) => void,
  ): Promise<LspResult> {
    external?.throwIfAborted();
    if (this.waiterCount >= SLOT_LIMITS.maxWaiting + 1) return Promise.reject(lspBusyError());
    const key = flightKey(request);
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = this.enqueueSingle(request, controller.signal, serverId);
      flight = { controller, promise, waiters: 0 };
      this.flights.set(key, flight);
    }
    const active = flight;
    this.waiterCount++;
    const generation = this.generation;
    return joinSlotFlight(
      active,
      external,
      () => {
        this.waiterCount--;
        if (!active.waiters && this.flights.get(key) === active) this.flights.delete(key);
      },
      (completion) => {
        if (this.isResultStale(generation, completion.settledGeneration)) throw lspChangedError();
        onSettled?.(completion);
        return structuredClone(completion.result);
      },
    );
  }

  queryBatch(
    request: LspBatchQuery,
    external?: AbortSignal,
    serverId = this.server.id,
    onSettled?: (completion: SlotCompletion) => void,
  ): Promise<LspBatchItemOutcome[]> {
    external?.throwIfAborted();
    if (
      this.waiterCount >= SLOT_LIMITS.maxWaiting + 1 ||
      this.queue.length >= SLOT_LIMITS.maxWaiting
    )
      return Promise.reject(lspBusyError());
    const signal = buildSlotJobSignal(this.stopped.signal, SLOT_LIMITS.toolMs, external);
    const { generation, queuedSource } = this.prepareEnqueue(
      buildBatchBaseReadRequest(request),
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
          resolve: (completion) => {
            if (!release()) return;
            if (this.isResultStale(generation, completion.settledGeneration))
              reject(lspChangedError());
            else {
              onSettled?.(completion);
              resolve(completion.outcomes);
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
  private prepareEnqueue(
    request: LspQuery | ReturnType<typeof buildBatchBaseReadRequest>,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.clearTimers();
    if (this.idle && this.connection && this.underPressure()) this.invalidate();
    // 单查和批查均须在压力淘汰后、入队前绑定同一代次与快照。
    const generation = this.generation;
    const queuedSource = captureQueuedSourceSnapshot(
      Boolean(this.active),
      request,
      generation,
      () => this.generation,
      this.trustedRoot,
      signal,
    );
    return { generation, queuedSource };
  }

  private enqueueSingle(
    request: LspQuery,
    external: AbortSignal,
    serverId: string,
  ): Promise<SingleSlotRunResult> {
    if (this.queue.length >= SLOT_LIMITS.maxWaiting) return Promise.reject(lspBusyError());
    const signal = buildSlotJobSignal(this.stopped.signal, SLOT_LIMITS.toolMs, external);
    const { generation: expectedGeneration, queuedSource } = this.prepareEnqueue(request, signal);
    return new Promise((resolve, reject) =>
      enqueueSingleSlotJob(
        this.queue,
        { request, serverId, signal, expectedGeneration, queuedSource, resolve, reject },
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
    // 先交付当前结果再推进下一队列任务，消除重复 disconnect("closed") 与 pump 早于 resolve 带来的微任务竞态。
    this.active = execution.then(
      (value) => {
        this.active = undefined;
        if (job.kind === "batch") job.resolve(value as BatchSlotRunResult);
        else job.resolve(value as SingleSlotRunResult);
        this.pump();
      },
      async (error) => {
        if (this.shouldDisconnectAfterRun() && this.connection) {
          await this.disconnect("closed").catch(() => undefined);
        }
        this.active = undefined;
        job.reject(error);
        this.pump();
      },
    );
  }

  deliveryGuard(generation: number) {
    const revision = this.changes.revision;
    return () => this.generation === generation && this.changes.revision === revision;
  }

  canSoftRetryDelivery(generation: number) {
    const revision = this.changes.revision;
    return () => this.changes.revision === revision && this.isOnlySoftInvalidation(generation);
  }

  private isOnlySoftInvalidation(since: number) {
    return (
      this.generation > since &&
      this.lastExplicitInvalidationGen <= since &&
      !this.hasActiveWrites?.(this.root)
    );
  }

  private isResultStale(expectedGen: number, settledGen: number) {
    return settledGen !== this.generation || this.lastExplicitInvalidationGen > expectedGen;
  }

  private createBatchContext() {
    const { root, serverRoot, server, trustedRoot } = this;
    return {
      server,
      trustedRoot,
      getGeneration: () => this.generation,
      isOnlySoftInvalidation: (since: number) => this.isOnlySoftInvalidation(since),
      getLoadedGeneration: () => this.loadedGeneration,
      hasConnection: () => Boolean(this.connection),
      hasConnectionFailure: () => Boolean(this.connection?.failure),
      getCapabilities: () => this.capabilities,
      nextVersion: () => ++this.version,
      ensureConnection: this.ensureConnection.bind(this),
      flushWatchedChanges: (c: LanguageConnection, u: string, s: AbortSignal) =>
        this.changes.flush(c, s, u),
      verifyServerRootUnchanged: server.projectRootMode
        ? async (file: string, signal: AbortSignal) =>
            (await resolveServerProjectRoot(root, file, server, signal, trustedRoot)) === serverRoot
        : undefined,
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
      this.externalReplaceDetected =
        this.server.projectRootMode === "go" &&
        (await hasExternalGoReplace(connectionRoot, sourceRoot));
      await this.changes.prepareForNewConnection(sourceRoot, signal);
      this.externalReplaceDetected ||= this.changes.hasExternalDependencyRisk();
      this.watcherFailed =
        Boolean(this.server.watchMode) && !this.changes.startWatching(sourceRoot);
      const initStartedAt = performance.now();
      const server = this.server.rustcPath
        ? await prepareRustServer(this.server, connectionRoot, signal)
        : this.server;
      this.connection = await LanguageConnection.start(
        server,
        connectionRoot,
        signal,
        (sid, code, stderr) => {
          this.onStderr?.(sid, code, stderr);
          this.onLifecycleEvent?.({ type: "stderr", serverId: sid, code, stderr });
        },
        sourceRoot,
        { workspaceIdentity, remoteSessionId },
      );
      this.capabilities = await initialize(this.connection, signal, server);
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
    this.connection.registerServer(this.onLspConnection, {
      root: sourceRoot,
      serverId,
      workspaceIdentity: workspaceIdentity?.trim() || undefined,
      remoteSessionId,
    });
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
