import type { LspConnectionObserver } from "@lcode/contracts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { DocumentAnalysis } from "./diagnostics.js";
import { childEnvironment, sectionSettings, type InstalledLspServer } from "./server.js";
import { StderrBuffer } from "./stderr-buffer.js";
import { prepareBashProcessOwner, type BashProcessOwner } from "../exec/bash-process-owner.js";
import { isRecord, LspError } from "./documents.js";

const MAX_HEADER_BYTES = 8192;
const MAX_MESSAGE_BYTES = 16_000_000;
const SHUTDOWN_MS = 2000;
const protocolError = () =>
  new LspError("protocol_error", "Invalid language server protocol frame.");
const exited = () => new LspError("server_exited", "The language server stopped responding.");

// 字节边界可能落在 UTF-8 序列中间。只在完整帧到达后解码，限制头和正文各自的分配。
export class FrameReader {
  private header = Buffer.alloc(0);
  private body?: Buffer;
  private used = 0;

  push(chunk: Buffer, dispatch: (value: unknown) => void) {
    while (chunk.length) {
      if (!this.body) {
        const next = chunk.subarray(0, MAX_HEADER_BYTES - this.header.length);
        const buffer = Buffer.concat([this.header, next]);
        const at = buffer.indexOf("\r\n\r\n");
        if (at < 0) {
          if (buffer.length >= MAX_HEADER_BYTES) throw protocolError();
          this.header = buffer;
          return;
        }
        const lines = buffer.subarray(0, at).toString("latin1").split("\r\n");
        const fields = lines.filter((line) => /^content-length\s*:/i.test(line));
        const size = Number(/^content-length:\s*(\d+)\s*$/i.exec(fields[0] ?? "")?.[1]);
        if (
          fields.length !== 1 ||
          !Number.isSafeInteger(size) ||
          size <= 0 ||
          size > MAX_MESSAGE_BYTES
        )
          throw protocolError();
        chunk = chunk.subarray(at + 4 - this.header.length);
        this.header = Buffer.alloc(0);
        this.body = Buffer.allocUnsafe(size);
        this.used = 0;
      }
      const taken = chunk.copy(this.body, this.used);
      this.used += taken;
      chunk = chunk.subarray(taken);
      if (this.used === this.body.length) {
        const body = this.body;
        this.body = undefined;
        dispatch(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
      }
    }
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void };

export class LanguageConnection {
  private nextId = 1;
  private analysis?: DocumentAnalysis;
  private readonly pending = new Map<number, Pending>();
  private rustStatus?: "ok" | "warning" | "error";
  private rustRevision = 0;
  private onRustStatus?: () => void;
  private readonly closed: Promise<void>;
  private readonly stderr = new StderrBuffer();
  private stopping?: Promise<void>;
  private readonly registrations = new Map<string, () => void>();
  failure?: LspError;
  readonly workspaceFolders;

  static async start(
    server: InstalledLspServer,
    root: string,
    signal: AbortSignal,
    onStderr?: (serverId: string, code: string, stderr: string) => void,
    sourceRoot?: string,
  ) {
    const owner = await prepareBashProcessOwner(process.platform);
    let prepared: Awaited<ReturnType<NonNullable<InstalledLspServer["prepare"]>>> | undefined;
    try {
      signal.throwIfAborted();
      prepared = await server.prepare?.(root, sourceRoot);
      signal.throwIfAborted();
      const child = spawn(server.command, prepared?.args ?? server.args, {
        cwd: prepared?.cwd ?? root,
        env: { ...childEnvironment(server), ...prepared?.environment },
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: "pipe",
      });
      const connection = new LanguageConnection(
        child,
        owner,
        root,
        server.id,
        Boolean(server.tsserverPath),
        Boolean(server.waitForRust),
        Boolean(server.allowUnversionedPushDiagnostics),
        server.settings,
        prepared?.cleanup,
        onStderr,
      );
      owner.attach(child);
      return connection;
    } catch {
      await owner.settle();
      await prepared?.cleanup();
      signal.throwIfAborted();
      throw new LspError("unavailable", "Could not start the configured language server.");
    }
  }

  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly owner: BashProcessOwner,
    root: string,
    private readonly serverId: string,
    readonly bundledTypeScript: boolean,
    private readonly rustStatusEnabled: boolean,
    private readonly allowUnversionedPushDiagnostics: boolean,
    private readonly settings?: InstalledLspServer["settings"],
    private readonly cleanup?: () => Promise<void>,
    private readonly onStderr?: (serverId: string, code: string, stderr: string) => void,
  ) {
    this.workspaceFolders = [{ name: basename(root), uri: pathToFileURL(root).href }];
    this.closed = new Promise((resolve) => child.once("close", () => resolve()));
    const reader = new FrameReader();
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.failure) return;
      try {
        reader.push(chunk, (message) => this.receive(message));
      } catch {
        this.fail(protocolError());
      }
    });
    child.stderr.on("data", (chunk: Buffer) => this.stderr.push(chunk));
    child.once("error", () =>
      this.fail(new LspError("unavailable", "Could not start the configured language server.")),
    );
    child.once("exit", () => this.fail(exited()));
    child.stdout.once("end", () => this.fail(exited()));
    for (const pipe of [child.stdin, child.stdout, child.stderr])
      pipe.on("error", () => this.fail(exited()));
  }

  private fail(error: LspError) {
    if (this.failure) return;
    this.failure = error;
    if (!this.stopping) {
      const output = this.stderr.read();
      if (output) this.onStderr?.(this.serverId, error.code, output);
    }
    this.onRustStatus?.();
    this.analysis?.close(error);
    this.analysis = undefined;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    if (!this.stopping) void this.close().catch(() => {});
  }

  async waitForAnalysis(uri: string, version: number, signal: AbortSignal) {
    if (this.failure) throw this.failure;
    if (this.analysis?.uri !== uri || this.analysis.version !== version) throw protocolError();
    return this.analysis.wait(signal);
  }

  async waitForRust(signal: AbortSignal) {
    while (!this.rustStatus && !this.failure) {
      signal.throwIfAborted();
      const ready = Promise.withResolvers<void>();
      this.onRustStatus = ready.resolve;
      const abort = () => ready.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        await ready.promise;
      } finally {
        this.onRustStatus = undefined;
        signal.removeEventListener("abort", abort);
      }
    }
    signal.throwIfAborted();
    this.checkRust();
    // quiescent 只表示本轮加载结束。即使查询中途重载后恢复 ok，旧项目的结果也不能当作完整。
    const revision = this.rustRevision;
    // 工程加载成功不代表标准库存在；此时未知类型可能隐藏真实的类型错误。
    const cargo = sectionSettings(this.settings, "rust-analyzer.cargo");
    const missingSource = isRecord(cargo) && cargo.sysroot === null;
    return () => {
      this.checkRust();
      return !missingSource && this.rustStatus === "ok" && revision === this.rustRevision;
    };
  }

  private checkRust() {
    if (this.failure) throw this.failure;
    if (this.rustStatus === "error")
      throw new LspError(
        "unavailable",
        "Rust project loading failed. Check the local toolchain and offline dependencies.",
      );
  }

  private receive(value: unknown) {
    if (!isRecord(value) || value.jsonrpc !== "2.0") throw protocolError();
    const { method, id, params } = value;
    if (method === "experimental/serverStatus" && id === undefined && isRecord(params)) {
      if (!this.rustStatusEnabled) return;
      const health = params.health;
      if (health !== "ok" && health !== "warning" && health !== "error") throw protocolError();
      const next = params.quiescent === true ? health : undefined;
      if (this.rustStatus !== next) this.rustRevision++;
      this.rustStatus = next;
      if (this.rustStatus) this.onRustStatus?.();
      return;
    }
    if (method === "textDocument/publishDiagnostics" && id === undefined) {
      this.analysis?.publish(params);
      return;
    }
    if (typeof method === "string") {
      if (id === undefined) return;
      if (typeof id !== "number" && typeof id !== "string") throw protocolError();
      let reply: unknown;
      if (method === "workspace/workspaceFolders") reply = { id, result: this.workspaceFolders };
      else if (
        method === "workspace/configuration" &&
        isRecord(params) &&
        Array.isArray(params.items)
      )
        reply = {
          id,
          result: params.items.map((item) =>
            isRecord(item) ? sectionSettings(this.settings, item.section) : null,
          ),
        };
      else if (method === "workspace/applyEdit") reply = { id, result: { applied: false } };
      else reply = { id, error: { code: -32601, message: "Unsupported client request" } };
      this.write(reply);
      return;
    }
    const hasResult = "result" in value;
    const hasError = "error" in value;
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      hasResult === hasError ||
      (hasError &&
        (!isRecord(value.error) ||
          !Number.isSafeInteger(value.error.code) ||
          typeof value.error.message !== "string"))
    )
      throw protocolError();
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    if ("error" in value)
      pending.reject(new LspError("server_error", "The language server rejected the request."));
    else pending.resolve(value.result);
  }

  private write(payload: unknown) {
    if (this.failure) throw this.failure;
    const body = JSON.stringify({ jsonrpc: "2.0", ...(payload as object) });
    const size = Buffer.byteLength(body);
    if (size > MAX_MESSAGE_BYTES || this.child.stdin.writableLength > MAX_MESSAGE_BYTES) {
      // 写入超限时无法保证后续 didClose 送达，必须同时终止诊断等待和连接复用。
      const error = protocolError();
      this.fail(error);
      throw error;
    }
    try {
      this.child.stdin.write(`Content-Length: ${size}\r\n\r\n${body}`, (error) => {
        if (error) this.fail(exited());
      });
    } catch {
      this.fail(exited());
      throw this.failure;
    }
  }

  notify(method: string, params?: unknown) {
    // Rust 就绪前可能已推送诊断。只在 didOpen 与 didClose 之间保留本版本的最新通知。
    if (method === "textDocument/didOpen") {
      const doc = isRecord(params) && params.textDocument;
      if (!isRecord(doc) || typeof doc.uri !== "string" || typeof doc.version !== "number")
        throw protocolError();
      // 推断项目的辅助文档只参与语义计算，不能替换或关闭主文档的诊断订阅。
      if (!this.analysis)
        this.analysis = new DocumentAnalysis(
          doc.uri,
          doc.version,
          this.allowUnversionedPushDiagnostics,
        );
      else if (!this.bundledTypeScript || this.analysis.uri === doc.uri) throw protocolError();
    } else if (method === "textDocument/didClose") {
      const doc = isRecord(params) && params.textDocument;
      if (!isRecord(doc) || typeof doc.uri !== "string") throw protocolError();
      if (this.analysis?.uri === doc.uri) {
        this.analysis.close(protocolError());
        this.analysis = undefined;
      }
    }
    this.write({ method, params });
  }

  async request(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted();
    const id = this.nextId++;
    const onAbort = () => {
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      entry.reject(signal.reason);
      if (!this.failure) {
        try {
          this.notify("$/cancelRequest", { id });
        } catch {
          this.fail(exited());
        }
      }
    };
    try {
      return await new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        signal.addEventListener("abort", onAbort, { once: true });
        this.write({ method, id, params });
      });
    } finally {
      this.pending.delete(id);
      signal.removeEventListener("abort", onAbort);
    }
  }

  registerServer(
    observer: LspConnectionObserver | undefined,
    connection: Parameters<LspConnectionObserver>[0],
  ) {
    if (!observer) return;
    const { serverId, workspaceIdentity, remoteSessionId } = connection;
    const key = JSON.stringify([serverId, workspaceIdentity, remoteSessionId]);
    if (this.registrations.has(key)) return;
    this.registrations.set(key, observer(connection));
  }

  close(): Promise<void> {
    // 空闲时崩溃也经 fail 进入此处，不能等下一次查询或子进程清理成功才注销。
    const releases = [...this.registrations.values()];
    this.registrations.clear();
    for (const release of releases) release();
    this.stopping ??= Promise.resolve()
      .then(() => this.teardown())
      .catch((error) => {
        this.stopping = undefined;
        throw error;
      });
    return this.stopping;
  }

  private async teardown() {
    if (!this.failure) {
      const signal = AbortSignal.timeout(SHUTDOWN_MS);
      try {
        await this.request("shutdown", undefined, signal);
        this.notify("exit");
        this.child.stdin.end();
        await Promise.race([
          this.closed,
          new Promise<void>((resolve) => {
            if (signal.aborted) resolve();
            else signal.addEventListener("abort", () => resolve(), { once: true });
          }),
        ]);
      } catch {
        /* 强制回收由同一 OS owner 兜底。 */
      }
    }
    await this.owner.settle();
    if (this.child.exitCode === null && this.child.signalCode === null && this.child.pid)
      this.child.kill("SIGKILL");
    await this.closed;
    await this.cleanup?.();
  }
}
