import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdClientRequest,
  ExecdOutlineResponse,
  ExecdRunParams,
  ExecdRunResponse,
  ExecdServerFrame,
  ExecdStatsSnapshot,
  ManagedExecdRun,
} from "./execd-protocol.types.js";
import {
  callExecdBatch,
  callExecdInvalidate,
  callExecdOutline,
  callExecdSearchSymbols,
  callExecdStats,
  callExecdVfsGlob,
  callExecdVfsGrep,
  type ExecdPendingEntry,
  type ExecdSearchSymbolsResponse,
  type ExecdUnaryTransport,
  type ExecdVfsGlobResponse,
  type ExecdVfsGrepResponse,
} from "./execd-client-rpc.js";

import { isExecdOutcome } from "./execd-outcome.js";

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

export class ExecdClient {
  private child: ChildProcessByStdio<Writable, Readable, null> | undefined;
  private stdoutRemainder = "";
  private nextSeq = 1;
  private closed = false;
  private consecutiveBootFailures = 0;
  private currentChildHealthy = false;
  private readonly pending = new Map<string, ExecdPendingEntry>();
  private readonly unaryTransport: ExecdUnaryTransport;

  constructor(
    private readonly binaryPath: string,
    private readonly spawnEnv: NodeJS.ProcessEnv,
  ) {
    this.unaryTransport = {
      isUnavailable: () => this.closed || this.isCircuitOpen(),
      isRunning: () => this.isRunning(),
      nextId: (prefix) => this.nextId(prefix),
      registerPending: (id, entry) => this.pending.set(id, entry),
      deletePending: (id) => this.pending.delete(id),
      sendFrame: (frame) => this.sendFrame(frame),
    };
  }

  isRunning(): boolean {
    return this.child !== undefined && this.child.exitCode === null && !this.child.killed;
  }

  isCircuitOpen(): boolean {
    return this.consecutiveBootFailures >= MAX_CONSECUTIVE_BOOT_FAILURES;
  }

  private nextId(prefix: string): string {
    const id = `${prefix}_${this.nextSeq}`;
    this.nextSeq += 1;
    return id;
  }

  private ensureProcess(): ChildProcessByStdio<Writable, Readable, null> | undefined {
    if (this.closed || this.isCircuitOpen()) return undefined;
    // 旧进程 close 会结算其 pending；在它退出前不能让新的 child 接管同一张表。
    if (this.child) return this.isRunning() ? this.child : undefined;

    try {
      const child = spawn(this.binaryPath, [], {
        env: this.spawnEnv,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      // spawn 失败时 Node 返回无 pid 的 ChildProcess，error 事件稍后才到达。
      // 这里仍未发送请求，让每次启动失败恰好计入一次熔断。
      if (!child.pid) {
        child.once("error", () => {});
        this.consecutiveBootFailures++;
        return undefined;
      }
      this.stdoutRemainder = "";
      this.currentChildHealthy = false;
      this.child = child;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk));
      child.stdin.on("error", () => {
        if (child.pid && !child.killed) child.kill();
      });
      let handledExit = false;
      const onExit = (err?: Error) => {
        if (handledExit) return;
        handledExit = true;
        if (!this.closed && !this.currentChildHealthy) {
          this.consecutiveBootFailures += 1;
        }
        if (this.child === child) {
          this.child = undefined;
        }
        const reason = err ?? new Error("lcode-execd exited unexpectedly");
        const entries = [...this.pending.values()];
        this.pending.clear();
        for (const entry of entries) {
          entry.cleanup?.();
          entry.onDisconnect(reason);
        }
      };
      child.once("error", (err) => onExit(err));
      child.once("close", () => onExit());
      return child;
    } catch {
      this.consecutiveBootFailures += 1;
      this.child = undefined;
      return undefined;
    }
  }

  private handleStdoutChunk(chunk: string): void {
    this.stdoutRemainder += chunk;
    let newlineIdx = this.stdoutRemainder.indexOf("\n");
    while (newlineIdx !== -1) {
      const rawLine = this.stdoutRemainder.slice(0, newlineIdx).trim();
      this.stdoutRemainder = this.stdoutRemainder.slice(newlineIdx + 1);
      if (rawLine.length > 0) this.dispatchLine(rawLine);
      newlineIdx = this.stdoutRemainder.indexOf("\n");
    }
  }

  private dispatchLine(line: string): void {
    let frame: ExecdServerFrame;
    try {
      frame = JSON.parse(line) as ExecdServerFrame;
    } catch {
      this.child?.kill();
      return;
    }
    if (!frame || typeof frame !== "object" || typeof frame.event !== "string") {
      this.child?.kill();
      return;
    }
    if (!("id" in frame) || typeof frame.id !== "string") {
      this.child?.kill();
      return;
    }
    this.currentChildHealthy = true;
    this.consecutiveBootFailures = 0;
    this.pending.get(frame.id)?.onFrame(frame);
  }

  private sendFrame(frame: ExecdClientRequest): boolean {
    const child = this.ensureProcess();
    if (!child || !child.stdin.writable) return false;
    const line = `${JSON.stringify(frame)}\n`;
    try {
      child.stdin.write(line);
      return true;
    } catch {
      // 已进入 write，无法证明接收端未取得数据；由连接关闭统一结算在途请求。
      child.kill();
      return true;
    }
  }

  async run(params: ExecdRunParams): Promise<ExecdRunResponse | undefined> {
    return await this.startManagedRun(params).completion;
  }

  private settleRequest(id: string, cleanup: () => void): void {
    this.pending.delete(id);
    cleanup();
  }

  startManagedRun(params: ExecdRunParams): ManagedExecdRun {
    if (this.closed || this.isCircuitOpen() || params.signal?.aborted) {
      const noop = () => {};
      return {
        id: "closed",
        completion: Promise.resolve(undefined),
        promoteBackground: noop,
        cancel: noop,
        detachAbort: noop,
      };
    }
    const id = this.nextId("run");
    let abortDetached = false;
    const cancel = () => {
      if (this.isRunning()) this.sendFrame({ op: "cancel", target_id: id });
    };
    const promoteBackground = () => {
      if (this.isRunning()) this.sendFrame({ op: "promote_background", target_id: id });
    };
    const onAbort = () => {
      if (!abortDetached) cancel();
    };
    const detachAbort = () => {
      if (abortDetached) return;
      abortDetached = true;
      params.signal?.removeEventListener("abort", onAbort);
    };

    const completion = new Promise<ExecdRunResponse | undefined>((resolve) => {
      this.pending.set(id, {
        cleanup: detachAbort,
        onDisconnect: () => resolve({ kind: "outcome_unknown", requestId: id }),
        onFrame: (frame) => {
          if (frame.event === "started") params.onStarted?.(frame.pid);
          else if (frame.event === "progress") {
            params.onProgress?.({
              elapsedMs: frame.elapsed_ms,
              pid: frame.pid,
              stdoutBytes: frame.stdout_bytes,
              stderrBytes: frame.stderr_bytes,
              stdoutTail: frame.stdout_tail,
              stderrTail: frame.stderr_tail,
            });
          } else if (frame.event === "completed" && isExecdOutcome(frame.outcome)) {
            this.settleRequest(id, detachAbort);
            resolve({ kind: "completed", outcome: frame.outcome });
          } else if (frame.event === "fallback_external") {
            this.settleRequest(id, detachAbort);
            resolve({ kind: "fallback_external" });
          } else {
            this.settleRequest(id, detachAbort);
            resolve({ kind: "outcome_unknown", requestId: id });
          }
        },
      });

      const sent = this.sendFrame({
        op: "exec_run",
        id,
        command: params.command,
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.workspaceRoot ? { workspace_root: params.workspaceRoot } : {}),
        ...(params.extraReadRoots && params.extraReadRoots.length > 0
          ? { extra_read_roots: [...params.extraReadRoots] }
          : {}),
        ...(params.env ? { env: params.env } : {}),
        ...(params.stdinB64 ? { stdin_b64: params.stdinB64 } : {}),
        ...(params.timeoutMs !== undefined ? { timeout_ms: params.timeoutMs } : {}),
        ...(params.outputLimit ? { output_limit: params.outputLimit } : {}),
        ...(params.forceExternal ? { force_external: true } : {}),
        ...(params.builtinOnly ? { builtin_only: true } : {}),
        ...(params.killDescendantsOnExit !== undefined
          ? { kill_descendants_on_exit: params.killDescendantsOnExit }
          : {}),
      });
      if (!sent) {
        this.settleRequest(id, detachAbort);
        resolve(undefined);
        return;
      }
      if (params.signal?.aborted) onAbort();
      else params.signal?.addEventListener("abort", onAbort, { once: true });
    });

    return { id, completion, promoteBackground, cancel, detachAbort };
  }

  batch(params: ExecdBatchParams): Promise<ExecdBatchResponse | undefined> {
    return callExecdBatch(this.unaryTransport, params);
  }

  invalidate(paths: readonly string[]): Promise<void> {
    return callExecdInvalidate(this.unaryTransport, paths);
  }

  outline(
    request: { path: string; workspaceRoot?: string; maxSymbols?: number },
    signal?: AbortSignal,
  ): Promise<ExecdOutlineResponse | undefined> {
    return callExecdOutline(this.unaryTransport, request, signal);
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
  ): Promise<ExecdSearchSymbolsResponse | undefined> {
    return callExecdSearchSymbols(this.unaryTransport, request, signal);
  }

  vfsGlob(
    request: { path: string; patterns: string[]; maxCandidates?: number },
    signal?: AbortSignal,
  ): Promise<ExecdVfsGlobResponse | undefined> {
    return callExecdVfsGlob(this.unaryTransport, request, signal);
  }

  vfsGrep(
    request: {
      path: string;
      pattern: string;
      globs?: string[];
      typeGlobs?: string[];
      outputMode?: "files_with_matches" | "content" | "count";
      ignoreCase?: boolean;
      multiline?: boolean;
      onlyMatching?: boolean;
      beforeContext?: number;
      afterContext?: number;
      maxFileSizeBytes?: number;
      maxCandidates?: number;
    },
    signal?: AbortSignal,
  ): Promise<ExecdVfsGrepResponse | undefined> {
    return callExecdVfsGrep(this.unaryTransport, request, signal);
  }

  stats(signal?: AbortSignal): Promise<ExecdStatsSnapshot | undefined> {
    return callExecdStats(this.unaryTransport, signal);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const active = this.child;
    if (!active || !this.isRunning()) {
      return;
    }
    const id = this.nextId("bye");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        try {
          active.kill("SIGKILL");
        } catch {}
        resolve();
      }, 250);
      timer.unref?.();
      const cleanup = () => clearTimeout(timer);
      this.pending.set(id, {
        cleanup,
        onDisconnect: () => resolve(),
        onFrame: (frame) => {
          if (frame.event === "shutdown_ack") {
            this.pending.delete(id);
            cleanup();
            resolve();
          }
        },
      });
      try {
        active.stdin.write(`${JSON.stringify({ op: "shutdown", id })}\n`);
        active.stdin.end();
      } catch {
        this.pending.delete(id);
        cleanup();
        try {
          active.kill("SIGKILL");
        } catch {}
        resolve();
      }
    });
  }
}
