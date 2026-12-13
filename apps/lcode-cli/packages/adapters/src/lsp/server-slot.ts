import type {
  LspBatchItemOutcome,
  LspBatchQuery,
  LspConnectionObserver,
  LspLifecycleEvent,
  LspLifecycleObserver,
  LspQuery,
  LspQueryExecutionMeta,
} from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { runBatchOnSlot, runSingleOnSlot } from "./batch-query.js";
import { LanguageConnection } from "./connection.js";
import { LspError, readSource } from "./documents.js";
import { initialize } from "./query-document.js";
import type { InstalledLspServer } from "./server.js";

const MAX_WAITING = 8;
const IDLE_MS = 300_000;
const HEAVY_IDLE_MS = 120_000;
const PRESSURE_CHECK_MS = 30_000;
const TOOL_MS = 60_000;

export type EvictReason = Extract<LspLifecycleEvent, { type: "evicted" }>["reason"];

export const lspUnavailableError = () =>
  new LspError(
    "unavailable",
    "No language server is available for this file. Use Outline, Grep or Read on the same target.",
  );
export const lspBusyError = () =>
  new LspError("busy", "Language servers are busy. Try again later.");
const lspChangedError = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

type SingleJob = {
  kind: "single";
  request: LspQuery;
  serverId: string;
  signal: AbortSignal;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  resolve: (value: LspResult) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

type BatchJob = {
  kind: "batch";
  request: LspBatchQuery;
  serverId: string;
  signal: AbortSignal;
  onMeta?: (meta: LspQueryExecutionMeta) => void;
  resolve: (value: LspBatchItemOutcome[]) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

type SlotJob = SingleJob | BatchJob;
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
  ) {}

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
        onMeta,
        resolve: (value) => {
          if (release()) resolve(value);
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
    // Pyright 在外部修改依赖后仍会返回旧类型。未验证文件监视的服务每次查询后释放。
    const execution =
      job.kind === "batch"
        ? runBatchOnSlot(this.batchContext(), job)
        : runSingleOnSlot(this.batchContext(), job);
    this.active = execution
      .finally(async () => {
        if (this.server.reuse === false) await this.disconnect("closed");
      })
      .finally(() => {
        this.active = undefined;
        this.pump();
      })
      .then(
        (value) => {
          if (job.kind === "batch") job.resolve(value as LspBatchItemOutcome[]);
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
      disconnect: this.disconnect.bind(this),
      validateSource: this.validateSource.bind(this),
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
        reuse: this.server.reuse !== false,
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

  private async validateSource(
    request: Pick<LspQuery, "workspaceRoot" | "filePath" | "position" | "symbolName">,
    source: Awaited<ReturnType<typeof readSource>>,
    generation: number,
    signal: AbortSignal,
  ) {
    const latest = await readSource(request, signal, this.trustedRoot).catch(() => {
      signal.throwIfAborted();
      throw lspChangedError();
    });
    signal.throwIfAborted();
    if (generation !== this.generation || latest.uri !== source.uri || latest.text !== source.text)
      throw lspChangedError();
  }

  private async disconnect(reason?: EvictReason) {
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
