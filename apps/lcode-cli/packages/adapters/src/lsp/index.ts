import { extname, isAbsolute, relative, resolve } from "node:path";
import { freemem, totalmem } from "node:os";
import type { LspConnectionObserver, LspManager, LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";
import { createHash } from "node:crypto";
import type { InstalledLspServer } from "./server.js";
export type { InstalledLspServer } from "./server.js";
import { LanguageConnection } from "./connection.js";
import { LspError, readSource } from "./documents.js";
import { resolveServerProjectRoot } from "./project-root.js";
import { initialize, queryDocument } from "./query-document.js";

const MAX_SERVERS = 4;
const MAX_WAITING = 8;
const IDLE_MS = 300_000;
const HEAVY_IDLE_MS = 120_000;
const PRESSURE_CHECK_MS = 30_000;
const lowMemory = () => freemem() < Math.min(512 * 1024 * 1024, totalmem() / 10);
const TOOL_MS = 60_000;
const unavailable = () =>
  new LspError(
    "unavailable",
    "No language server is available for this file. Use Outline, Grep or Read on the same target.",
  );
const busy = () => new LspError("busy", "Language servers are busy. Try again later.");
const changed = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

type Job = {
  request: LspQuery;
  serverId: string;
  signal: AbortSignal;
  resolve: (value: LspResult) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

type Flight = { controller: AbortController; promise: Promise<LspResult>; waiters: number };

class ServerSlot {
  private connection?: LanguageConnection;
  private capabilities: Record<string, unknown> = {};
  private version = 0;
  private generation = 0;
  private loadedGeneration = -1;
  private readonly stopped = new AbortController();
  private readonly queue: Job[] = [];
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
    private readonly evict: () => void,
    private readonly underPressure: () => boolean,
    private readonly onLspConnection?: LspConnectionObserver,
    private readonly onStderr?: (serverId: string, code: string, stderr: string) => void,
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

  query(request: LspQuery, external?: AbortSignal, serverId = this.server.id): Promise<LspResult> {
    external?.throwIfAborted();
    if (this.waiterCount >= MAX_WAITING + 1) return Promise.reject(busy());
    const key = JSON.stringify([
      request.filePath,
      request.operation,
      request.position.line,
      request.position.character,
      request.query,
      request.symbolName,
    ]);
    let flight = this.flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = this.enqueue(request, controller.signal, serverId);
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
          if (generation !== this.generation) reject(changed());
          else resolve(structuredClone(output));
        },
        (error) => {
          if (finish()) reject(error);
        },
      );
    });
  }

  private enqueue(request: LspQuery, external: AbortSignal, serverId: string): Promise<LspResult> {
    if (this.queue.length >= MAX_WAITING) return Promise.reject(busy());
    const signals = [this.stopped.signal, AbortSignal.timeout(TOOL_MS)];
    if (external) signals.push(external);
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    clearTimeout(this.idleTimer);
    clearInterval(this.pressureTimer);
    if (this.idle && this.connection && this.underPressure()) this.invalidate();
    return new Promise((resolve, reject) => {
      const job: Job = {
        request,
        serverId,
        signal,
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
    this.idleTimer = setTimeout(this.evict, delay).unref();
    this.pressureTimer = setInterval(() => {
      if (this.idle && this.underPressure()) this.evict();
    }, PRESSURE_CHECK_MS).unref();
  }

  private pump() {
    if (this.active || this.stopped.signal.aborted) return;
    const job = this.queue.shift();
    if (!job) {
      this.lastUsed = performance.now();
      if (!this.connection || this.underPressure()) this.evict();
      else this.scheduleIdle(this.server.heavy ? HEAVY_IDLE_MS : IDLE_MS);
      return;
    }
    job.signal.removeEventListener("abort", job.abort);
    // Pyright 在外部修改依赖后仍会返回旧类型。未验证文件监视的服务每次查询后释放。
    this.active = this.run(job)
      .finally(async () => {
        if (this.server.reuse === false) await this.disconnect();
      })
      .finally(() => {
        this.active = undefined;
        this.pump();
      })
      .then(job.resolve, job.reject);
  }

  private async run({ request, serverId, signal }: Job): Promise<LspResult> {
    const generation = this.generation;
    const source = await readSource(request, signal, this.trustedRoot);
    if (this.loadedGeneration !== generation || this.connection?.failure) await this.disconnect();
    const reused = Boolean(this.connection);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (generation !== this.generation) throw changed();
      try {
        if (!this.connection) {
          const connectionRoot = this.server.projectRootMode ? this.serverRoot : source.root;
          this.connection = await LanguageConnection.start(
            this.server,
            connectionRoot,
            signal,
            this.onStderr,
          );
          this.capabilities = await initialize(this.connection, signal, this.server);
          this.loadedGeneration = generation;
        }
        signal.throwIfAborted();
        if (generation !== this.generation) throw changed();
        if (this.connection.failure) throw this.connection.failure;
        const workspaceIdentity = request.workspaceIdentity?.trim() || undefined;
        const regKey = JSON.stringify([serverId, workspaceIdentity, request.remoteSessionId]);
        this.connection.registerServer(regKey, () =>
          this.onLspConnection?.({
            root: source.root,
            serverId,
            workspaceIdentity,
            remoteSessionId: request.remoteSessionId,
          }),
        );
        const output = await queryDocument(
          this.connection,
          this.capabilities,
          this.server,
          request,
          source,
          ++this.version,
          signal,
        );
        await this.validateSource(request, source, generation, signal);
        return { ...output, sourceHash: createHash("sha256").update(source.text).digest("hex") };
      } catch (error) {
        if (
          error instanceof LspError &&
          error.code === "unsupported_operation" &&
          this.loadedGeneration === generation
        )
          throw error;
        await this.disconnect();
        signal.throwIfAborted();
        if (error instanceof Error && error.name === "TimeoutError")
          throw new LspError("timeout", "Language server request timed out.");
        if (
          !reused ||
          attempt !== 0 ||
          !(error instanceof LspError && error.code === "server_exited")
        )
          throw error;
        // 只读恢复也必须绑定原文件版本与实例代次，不能沿用切换后的目标。
        await this.validateSource(request, source, generation, signal);
      }
    }
  }

  private async validateSource(
    request: LspQuery,
    source: Awaited<ReturnType<typeof readSource>>,
    generation: number,
    signal: AbortSignal,
  ) {
    const latest = await readSource(request, signal, this.trustedRoot).catch(() => {
      signal.throwIfAborted();
      throw changed();
    });
    signal.throwIfAborted();
    if (generation !== this.generation || latest.uri !== source.uri || latest.text !== source.text)
      throw changed();
  }

  private async disconnect() {
    this.loadedGeneration = -1;
    await this.connection?.close();
    this.connection = undefined;
  }

  close() {
    clearTimeout(this.idleTimer);
    clearInterval(this.pressureTimer);
    this.stopped.abort(unavailable());
    this.closing ??= Promise.resolve(this.active)
      .then(() => this.disconnect())
      .catch((error) => {
        this.closing = undefined;
        throw error;
      });
    return this.closing;
  }
}

export function createLspManager(
  servers: readonly InstalledLspServer[],
  trustedRootFor?: (workspaceRoot: string) => string | undefined,
  underPressure: () => boolean = lowMemory,
  onLspConnection?: LspConnectionObserver,
  onStderr?: (serverId: string, code: string, stderr: string) => void,
): LspManager {
  const slots = new Map<string, ServerSlot>();
  const providers = new Map<string, InstalledLspServer>();
  const slotServers = new Map<string, InstalledLspServer>();
  const ids = new Set<string>();
  for (const server of servers) {
    if (!isAbsolute(server.command) || ids.has(server.id)) throw unavailable();
    ids.add(server.id);
    const slotKey = server.slotId ?? server.id;
    const existing = slotServers.get(slotKey);
    const merged = existing ? { ...existing.extensions } : {};
    for (const [extension, languageId] of Object.entries(server.extensions)) {
      if (providers.has(extension)) throw unavailable();
      providers.set(extension, server);
      merged[extension] = languageId;
    }
    slotServers.set(slotKey, {
      ...(existing ?? server),
      extensions: merged,
      inferredExtensions: server.inferredExtensions ?? merged,
    });
  }
  let closed = false;
  let invalidationCount = 0;
  async function remove(key: string, slot: ServerSlot) {
    await slot.close();
    if (slots.get(key) === slot) slots.delete(key);
  }
  return {
    async query(request, options) {
      const root = resolve(request.workspaceRoot);
      const server = providers.get(extname(request.filePath).toLowerCase());
      const trustedRoot = trustedRootFor?.(root);
      if (trustedRootFor && !trustedRoot)
        throw new LspError("permission_denied", "The workspace root is not trusted.");
      if (!server || !isAbsolute(request.workspaceRoot)) throw unavailable();
      const slotKey = server.slotId ?? server.id;
      const slotServer = slotServers.get(slotKey)!;
      const beforeResolve = invalidationCount;
      const serverRoot = slotServer.projectRootMode
        ? await resolveServerProjectRoot(root, request.filePath, slotServer)
        : root;
      if (beforeResolve !== invalidationCount) throw changed();
      const key = JSON.stringify([
        request.workspaceIdentity?.trim() || root,
        root,
        serverRoot,
        request.remoteSessionId,
        slotKey,
      ]);
      for (;;) {
        options?.signal?.throwIfAborted();
        if (closed) throw unavailable();
        const current = slots.get(key);
        if (current?.stoppedAccepting) {
          await remove(key, current);
          continue;
        }
        if (current) return current.query(request, options?.signal, server.id);
        if (slots.size >= MAX_SERVERS) {
          const victim = [...slots]
            .filter(([, slot]) => slot.idle)
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
          if (!victim) throw busy();
          await remove(...victim);
          continue;
        }
        const slot = new ServerSlot(
          slotServer,
          root,
          serverRoot,
          trustedRoot,
          () => {
            void remove(key, slot).catch(() => {});
          },
          underPressure,
          onLspConnection,
          onStderr,
        );
        slots.set(key, slot);
        return slot.query(request, options?.signal, server.id);
      }
    },
    invalidate(workspaceRoot) {
      invalidationCount++;
      const root = workspaceRoot && resolve(workspaceRoot);
      const canonical = root && trustedRootFor?.(root);
      for (const slot of slots.values()) {
        if (!root || !relative(slot.root, root) || (canonical && canonical === slot.trustedRoot))
          slot.invalidate();
      }
    },
    async close() {
      closed = true;
      const results = await Promise.allSettled([...slots].map(([key, slot]) => remove(key, slot)));
      const failure = results.find((result) => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  };
}
