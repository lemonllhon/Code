import { extname, isAbsolute, relative, resolve } from "node:path";
import { freemem, totalmem } from "node:os";
import type { LspManager, LspQuery } from "@lcode/contracts";
import type { LspOperation, LspResult } from "@lcode/shared";
import type { InstalledLspServer } from "./server.js";
export type { InstalledLspServer } from "./server.js";
import { LanguageConnection } from "./connection.js";
import { isRecord, LspError, malformed, readSource, translateResult } from "./documents.js";

const MAX_SERVERS = 2;
const MAX_WAITING = 8;
const IDLE_MS = 300_000;
const HEAVY_IDLE_MS = 120_000;
const PRESSURE_CHECK_MS = 30_000;
const lowMemory = () => freemem() < Math.min(512 * 1024 * 1024, totalmem() / 10);
const INITIALIZE_MS = 15_000;
const REQUEST_MS = 30_000;
const TOOL_MS = 60_000;
const operations: Record<LspOperation, { method: string; capability: string }> = {
  goToDefinition: { method: "textDocument/definition", capability: "definitionProvider" },
  goToImplementation: {
    method: "textDocument/implementation",
    capability: "implementationProvider",
  },
  findReferences: { method: "textDocument/references", capability: "referencesProvider" },
  hover: { method: "textDocument/hover", capability: "hoverProvider" },
};
const unavailable = () =>
  new LspError(
    "unavailable",
    "No language server is available for this file. Use Outline, Grep or Read on the same target.",
  );
const busy = () => new LspError("busy", "Language servers are busy. Try again later.");
const changed = () =>
  new LspError("source_changed", "The workspace changed during navigation. Read the file again.");

async function initialize(
  connection: LanguageConnection,
  signal: AbortSignal,
  server: InstalledLspServer,
) {
  const { workspaceFolders } = connection;
  const response = await connection.request(
    "initialize",
    {
      processId: process.pid,
      rootUri: workspaceFolders[0]!.uri,
      workspaceFolders,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        ...(server.waitForRust ? { experimental: { serverStatusNotification: true } } : {}),
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          definition: { linkSupport: true },
          implementation: { linkSupport: true },
          hover: { contentFormat: ["plaintext", "markdown"] },
        },
      },
      initializationOptions: server.initializationOptions ?? {
        disableAutomaticTypingAcquisition: true,
        ...(server.tsserverPath
          ? { tsserver: { path: server.tsserverPath, useSyntaxServer: "never" } }
          : {}),
      },
    },
    AbortSignal.any([signal, AbortSignal.timeout(INITIALIZE_MS)]),
  );
  if (!isRecord(response) || !isRecord(response.capabilities)) return malformed();
  const caps = response.capabilities;
  if (caps.positionEncoding !== undefined && caps.positionEncoding !== "utf-16")
    throw new LspError("unsupported_encoding", "The server must support UTF-16 coordinates.");
  const sync = caps.textDocumentSync;
  if (sync !== 1 && sync !== 2 && !(isRecord(sync) && sync.openClose === true))
    throw new LspError(
      "unsupported_operation",
      "The server must support opening and closing documents.",
    );
  connection.notify("initialized", {});
  return caps;
}

type Job = {
  request: LspQuery;
  signal: AbortSignal;
  resolve: (value: LspResult) => void;
  reject: (error: unknown) => void;
  abort: () => void;
};

function excludeDeclarations(locations: unknown[], definition: unknown) {
  const key = (location: unknown) => {
    if (!isRecord(location)) return;
    const range = location.targetSelectionRange ?? location.range;
    if (!isRecord(range) || !isRecord(range.start)) return;
    return JSON.stringify([
      location.targetUri ?? location.uri,
      range.start.line,
      range.start.character,
    ]);
  };
  const declarations = new Set((Array.isArray(definition) ? definition : [definition]).map(key));
  declarations.delete(undefined);
  return locations.filter((item) => !declarations.has(key(item)));
}

class ServerSlot {
  private connection?: LanguageConnection;
  private capabilities: Record<string, unknown> = {};
  private version = 0;
  private generation = 0;
  private loadedGeneration = -1;
  private readonly stopped = new AbortController();
  private readonly queue: Job[] = [];
  private active?: Promise<void>;
  private idleTimer?: NodeJS.Timeout;
  private pressureTimer?: NodeJS.Timeout;
  private closing?: Promise<void>;
  lastUsed = performance.now();
  constructor(
    readonly server: InstalledLspServer,
    readonly root: string,
    readonly trustedRoot: string | undefined,
    private readonly evict: () => void,
    private readonly underPressure: () => boolean,
  ) {}

  get stoppedAccepting() {
    return this.stopped.signal.aborted;
  }

  get idle() {
    return !this.active && !this.closing;
  }
  invalidate() {
    this.generation++;
  }

  query(request: LspQuery, external?: AbortSignal): Promise<LspResult> {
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

  private async run({ request, signal }: Job): Promise<LspResult> {
    const generation = this.generation;
    const source = await readSource(request, signal, this.trustedRoot);
    if (this.loadedGeneration !== generation || this.connection?.failure) await this.disconnect();
    const reused = Boolean(this.connection);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      if (generation !== this.generation) throw changed();
      try {
        if (!this.connection) {
          this.connection = await LanguageConnection.start(this.server, source.root, signal);
          this.capabilities = await initialize(this.connection, signal, this.server);
          this.loadedGeneration = generation;
        }
        signal.throwIfAborted();
        if (generation !== this.generation) throw changed();
        const { method, capability } = operations[request.operation];
        if (this.capabilities[capability] !== true && !isRecord(this.capabilities[capability]))
          throw new LspError(
            "unsupported_operation",
            "The selected language server does not support this operation.",
          );
        const { uri, text } = source;
        const languageId = this.server.extensions[extname(request.filePath).toLowerCase()];
        this.connection.notify("textDocument/didOpen", {
          textDocument: { uri, text, languageId, version: ++this.version },
        });
        const connection = this.connection;
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]);
        const params = { textDocument: { uri }, position: request.position };
        const basedpyright = this.server.basedpyright;
        let value: unknown;
        try {
          if (this.server.waitForRust) await connection.waitForRust(deadline);
          // basedpyright 在后台枚举项目。过早查询只返回当前文件，等当前版本分析完成后再查跨文件结果。
          if (basedpyright && ["findReferences", "goToImplementation"].includes(request.operation))
            await connection.waitForAnalysis(uri, this.version, deadline);
          value = await connection.request(
            method,
            {
              ...params,
              ...(request.operation === "findReferences"
                ? { context: { includeDeclaration: true } }
                : {}),
            },
            deadline,
          );
          if (basedpyright && request.operation === "goToImplementation" && Array.isArray(value)) {
            // 服务端将接口自身也视为可赋值类型，按语义定义位置排除声明，保留其他文件和同文件子类。
            const definition = await connection.request(
              "textDocument/definition",
              params,
              deadline,
            );
            value = excludeDeclarations(value, definition);
          }
        } finally {
          if (!connection.failure)
            connection.notify("textDocument/didClose", { textDocument: { uri } });
        }
        const output = await translateResult(request.operation, value, source.root, signal);
        await this.validateSource(request, source, generation, signal);
        return output;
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
): LspManager {
  const slots = new Map<string, ServerSlot>();
  const providers = new Map<string, InstalledLspServer>();
  const ids = new Set<string>();
  for (const server of servers) {
    if (!isAbsolute(server.command) || ids.has(server.id)) throw unavailable();
    ids.add(server.id);
    for (const extension of Object.keys(server.extensions)) {
      if (providers.has(extension)) throw unavailable();
      providers.set(extension, server);
    }
  }
  let closed = false;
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
      const key = JSON.stringify([
        request.workspaceIdentity?.trim() || root,
        root,
        request.remoteSessionId,
        server.id,
      ]);
      for (;;) {
        options?.signal?.throwIfAborted();
        if (closed) throw unavailable();
        const current = slots.get(key);
        if (current?.stoppedAccepting) {
          await remove(key, current);
          continue;
        }
        if (current) return current.query(request, options?.signal);
        if (slots.size >= MAX_SERVERS) {
          const victim = [...slots]
            .filter(([, slot]) => slot.idle)
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
          if (!victim) throw busy();
          await remove(...victim);
          continue;
        }
        const slot = new ServerSlot(
          server,
          root,
          trustedRoot,
          () => {
            void remove(key, slot).catch(() => {});
          },
          underPressure,
        );
        slots.set(key, slot);
        return slot.query(request, options?.signal);
      }
    },
    invalidate(workspaceRoot) {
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
