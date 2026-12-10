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
  ManagedExecdRun,
} from "./execd-protocol.types.js";

export type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdOutlineResponse,
  ExecdRunParams,
  ExecdRunResponse,
  ManagedExecdRun,
};

const MAX_CONSECUTIVE_BOOT_FAILURES = 3;

interface PendingEntry {
  onFrame: (frame: ExecdServerFrame) => void;
  onDisconnect: (reason: Error) => void;
  cleanup?: () => void;
}

export class ExecdClient {
  private child: ChildProcessByStdio<Writable, Readable, null> | undefined;
  private stdoutRemainder = "";
  private nextSeq = 1;
  private closed = false;
  private consecutiveBootFailures = 0;
  private currentChildHealthy = false;
  private readonly pending = new Map<string, PendingEntry>();

  constructor(
    private readonly binaryPath: string,
    private readonly spawnEnv: NodeJS.ProcessEnv,
  ) {}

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
    if (this.isRunning()) return this.child;

    try {
      const child = spawn(this.binaryPath, [], {
        env: this.spawnEnv,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      this.stdoutRemainder = "";
      this.currentChildHealthy = false;
      this.child = child;
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk));
      child.stdin.on("error", () => {});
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
      return;
    }
    this.currentChildHealthy = true;
    this.consecutiveBootFailures = 0;
    const id = "id" in frame ? frame.id : undefined;
    if (!id) return;
    this.pending.get(id)?.onFrame(frame);
  }

  private sendFrame(frame: ExecdClientRequest): boolean {
    const child = this.ensureProcess();
    if (!child || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify(frame)}\n`);
      return true;
    } catch {
      return false;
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
    if (this.closed || this.isCircuitOpen()) {
      const noop = () => {};
      return { id: "closed", completion: Promise.resolve(undefined), promoteBackground: noop, cancel: noop, detachAbort: noop };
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
        onDisconnect: () => resolve(undefined),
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
          } else if (frame.event === "completed") {
            this.settleRequest(id, detachAbort);
            resolve({ kind: "completed", outcome: frame.outcome });
          } else if (frame.event === "fallback_external") {
            this.settleRequest(id, detachAbort);
            resolve({ kind: "fallback_external" });
          } else if (frame.event === "protocol_error") {
            this.settleRequest(id, detachAbort);
            resolve(undefined);
          }
        },
      });

      const sent = this.sendFrame({
        op: "exec_run",
        id,
        command: params.command,
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.workspaceRoot ? { workspace_root: params.workspaceRoot } : {}),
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

  async batch(params: ExecdBatchParams): Promise<ExecdBatchResponse | undefined> {
    if (this.closed || this.isCircuitOpen()) return undefined;
    const id = this.nextId("batch");
    return await new Promise<ExecdBatchResponse | undefined>((resolve) => {
      const onAbort = () => {
        if (this.isRunning()) this.sendFrame({ op: "cancel", target_id: id });
      };
      const cleanup = () => params.signal?.removeEventListener("abort", onAbort);

      this.pending.set(id, {
        cleanup,
        onDisconnect: () => resolve(undefined),
        onFrame: (frame) => {
          if (frame.event === "batch_completed") {
            this.settleRequest(id, cleanup);
            resolve({ durationMs: frame.duration_ms, results: frame.results });
          } else if (frame.event === "protocol_error") {
            this.settleRequest(id, cleanup);
            resolve(undefined);
          }
        },
      });

      const sent = this.sendFrame({
        op: "exec_batch",
        id,
        jobs: params.jobs,
        ...(params.cwd ? { cwd: params.cwd } : {}),
        ...(params.workspaceRoot ? { workspace_root: params.workspaceRoot } : {}),
        ...(params.env ? { env: params.env } : {}),
        ...(params.defaultTimeoutMs !== undefined
          ? { default_timeout_ms: params.defaultTimeoutMs }
          : {}),
        ...(params.maxTotalInlineBytes !== undefined
          ? { max_total_inline_bytes: params.maxTotalInlineBytes }
          : {}),
        ...(params.failFast ? { fail_fast: true } : {}),
        ...(params.shellProgram ? { shell_program: params.shellProgram } : {}),
        ...(params.shellDialect ? { shell_dialect: params.shellDialect } : {}),
      });
      if (!sent) {
        this.settleRequest(id, cleanup);
        resolve(undefined);
        return;
      }
      if (params.signal?.aborted) onAbort();
      else params.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async invalidate(paths: readonly string[]): Promise<void> {
    if (this.closed || paths.length === 0 || !this.isRunning()) return;
    const id = this.nextId("inv");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve();
      }, 250);
      timer.unref?.();
      const cleanup = () => clearTimeout(timer);
      this.pending.set(id, {
        cleanup,
        onDisconnect: () => resolve(),
        onFrame: (frame) => {
          if (frame.event === "invalidate_ack" || frame.event === "protocol_error") {
            this.pending.delete(id);
            cleanup();
            resolve();
          }
        },
      });
      if (!this.sendFrame({ op: "invalidate", id, paths: [...paths] })) {
        this.pending.delete(id);
        cleanup();
        resolve();
      }
    });
  }

  async outline(
    request: { path: string; workspaceRoot?: string; maxSymbols?: number },
    signal?: AbortSignal,
  ): Promise<ExecdOutlineResponse | undefined> {
    if (this.closed || signal?.aborted || this.isCircuitOpen()) return undefined;
    const id = this.nextId("out");
    return await new Promise<ExecdOutlineResponse | undefined>((resolve) => {
      const onAbort = () => {
        this.pending.delete(id);
        resolve(undefined);
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      this.pending.set(id, {
        cleanup,
        onDisconnect: () => resolve(undefined),
        onFrame: (frame) => {
          if (frame.event === "outline_completed") {
            this.settleRequest(id, cleanup);
            resolve({
              durationMs: frame.duration_ms,
              language: frame.language,
              totalLines: frame.total_lines,
              symbols: frame.symbols,
              error: frame.error,
            });
          } else if (frame.event === "protocol_error") {
            this.settleRequest(id, cleanup);
            resolve(undefined);
          }
        },
      });
      if (
        !this.sendFrame({
          op: "outline",
          id,
          path: request.path,
          ...(request.workspaceRoot ? { workspace_root: request.workspaceRoot } : {}),
          ...(request.maxSymbols !== undefined ? { max_symbols: request.maxSymbols } : {}),
        })
      ) {
        this.pending.delete(id);
        cleanup();
        resolve(undefined);
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const active = this.child;
    if (!active || !this.isRunning()) {
      this.child = undefined;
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
    this.child = undefined;
  }
}
