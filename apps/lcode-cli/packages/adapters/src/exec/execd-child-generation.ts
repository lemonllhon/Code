import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { ExecdPendingEntry } from "./execd-client-rpc.js";
import type { ExecdClientRequest, ExecdServerFrame } from "./execd-protocol.types.js";

const SOFT_TERMINATE_MS = 250;
const HARD_KILL_MS = 500;
const EXIT_CONFIRM_TIMEOUT_MS = 2_000;

export interface ExecdGenerationExitReport {
  ackMs?: number;
  closeMs: number;
  exitUnconfirmed: boolean;
}

/**
 * 单代物理 `lcode-execd` 子进程封装：独立持有 stdout 拼帧缓冲、pending 请求表、能力集与真实 OS `close` 退出 Promise。
 * 原因：旧实现跨代共用同一 pending 表与 stdoutRemainder，且收到 shutdown_ack 即提前取消看门狗返回成功；
 * 修复依据：按代隔离全部连接状态，以 OS `close` 作为唯一真实退出判据，并提供 250ms/500ms/2000ms 有界退出阶梯。
 */
export class ExecdChildGeneration {
  readonly pid: number;
  readonly exitPromise: Promise<void>;
  healthy = false;
  capabilities: ReadonlySet<string> | undefined;
  exitUnconfirmed = false;
  private stdoutRemainder = "";
  private closed = false;
  private intentionalExit = false;
  private terminatePromise: Promise<ExecdGenerationExitReport> | undefined;
  private readonly pending = new Map<string, ExecdPendingEntry>();
  private resolveExit!: () => void;

  private constructor(
    readonly generation: number,
    private readonly child: ChildProcessByStdio<Writable, Readable, null>,
    pid: number,
    private readonly onValidFrame: (frame: ExecdServerFrame) => void,
    private readonly onExited: (
      gen: ExecdChildGeneration,
      healthy: boolean,
      intentional: boolean,
    ) => void,
  ) {
    this.pid = pid;
    this.exitPromise = new Promise<void>((resolve) => {
      this.resolveExit = resolve;
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdoutChunk(chunk));
    child.stdin.on("error", () => {
      if (child.pid && !child.killed) {
        try {
          child.kill();
        } catch {}
      }
    });

    let settled = false;
    const settleClose = (err?: Error) => {
      if (settled) return;
      settled = true;
      this.closed = true;
      this.exitUnconfirmed = false;
      const entries = [...this.pending.values()];
      this.pending.clear();
      const reason = err ?? new Error("lcode-execd exited unexpectedly");
      for (const entry of entries) {
        entry.cleanup?.();
        entry.onDisconnect(reason);
      }
      this.onExited(this, this.healthy, this.intentionalExit);
      this.resolveExit();
    };

    // spawn 成功后等待 OS close 确保管道与进程句柄均已收口；仅当 close 前发生无法建程的 error 才兜底触发。
    child.once("close", () => settleClose());
    child.once("error", (err) => {
      if (child.exitCode !== null || !child.pid) settleClose(err);
    });
  }

  static trySpawn(params: {
    generation: number;
    binaryPath: string;
    spawnEnv: NodeJS.ProcessEnv;
    onValidFrame: (frame: ExecdServerFrame) => void;
    onExited: (gen: ExecdChildGeneration, healthy: boolean, intentional: boolean) => void;
  }): ExecdChildGeneration | undefined {
    try {
      const child = spawn(params.binaryPath, [], {
        env: params.spawnEnv,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
      });
      if (!child.pid) {
        child.once("error", () => {});
        return undefined;
      }
      return new ExecdChildGeneration(
        params.generation,
        child,
        child.pid,
        params.onValidFrame,
        params.onExited,
      );
    } catch {
      return undefined;
    }
  }

  isRunning(): boolean {
    return !this.closed && this.child.exitCode === null && !this.child.killed;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  supports(capability: string): boolean {
    return this.capabilities?.has(capability) === true;
  }

  registerPending(id: string, entry: ExecdPendingEntry): void {
    this.pending.set(id, entry);
  }

  deletePending(id: string): boolean {
    return this.pending.delete(id);
  }

  sendFrame(frame: ExecdClientRequest): boolean {
    if (!this.isRunning() || !this.child.stdin.writable) return false;
    const line = `${JSON.stringify(frame)}\n`;
    try {
      this.child.stdin.write(line);
      return true;
    } catch {
      // 已进入 write，无法证明接收端未取得数据；由连接关闭统一结算在途请求。
      try {
        this.child.kill();
      } catch {}
      return true;
    }
  }

  markIntentionalExit(): void {
    this.intentionalExit = true;
  }

  terminate(
    mode: "shutdown" | "accepted_park",
    nextId: (prefix: string) => string,
  ): Promise<ExecdGenerationExitReport> {
    if (this.terminatePromise) return this.terminatePromise;
    this.intentionalExit = true;
    if (this.closed) {
      return Promise.resolve({ closeMs: 0, exitUnconfirmed: false });
    }
    const startedMono = performance.now();
    this.terminatePromise = new Promise<ExecdGenerationExitReport>((resolve) => {
      let ackMs: number | undefined;
      const byeId = mode === "shutdown" ? nextId("bye") : undefined;
      if (byeId) {
        this.pending.set(byeId, {
          onDisconnect: () => {},
          onFrame: (frame) => {
            if (frame.event === "shutdown_ack") {
              ackMs = Math.max(0, Math.round(performance.now() - startedMono));
              this.pending.delete(byeId);
            }
          },
        });
      }

      try {
        if (mode === "shutdown" && byeId && this.child.stdin.writable) {
          this.child.stdin.write(`${JSON.stringify({ op: "shutdown", id: byeId })}\n`);
        }
        this.child.stdin.end();
      } catch {
        try {
          this.child.kill();
        } catch {}
      }

      const softTimer = setTimeout(() => {
        if (!this.closed) {
          try {
            this.child.kill("SIGTERM");
          } catch {}
        }
      }, SOFT_TERMINATE_MS);
      softTimer.unref?.();

      const hardTimer = setTimeout(() => {
        if (!this.closed) {
          this.forceKillProcessTree();
        }
      }, HARD_KILL_MS);
      hardTimer.unref?.();

      const ceilingTimer = setTimeout(() => {
        if (!this.closed) {
          this.exitUnconfirmed = true;
          if (byeId) this.pending.delete(byeId);
          resolve({
            ...(ackMs !== undefined ? { ackMs } : {}),
            closeMs: Math.max(0, Math.round(performance.now() - startedMono)),
            exitUnconfirmed: true,
          });
        }
      }, EXIT_CONFIRM_TIMEOUT_MS);
      ceilingTimer.unref?.();

      void this.exitPromise.then(() => {
        clearTimeout(softTimer);
        clearTimeout(hardTimer);
        clearTimeout(ceilingTimer);
        if (byeId) this.pending.delete(byeId);
        resolve({
          ...(ackMs !== undefined ? { ackMs } : {}),
          closeMs: Math.max(0, Math.round(performance.now() - startedMono)),
          exitUnconfirmed: false,
        });
      });
    });
    return this.terminatePromise;
  }

  private forceKillProcessTree(): void {
    try {
      if (process.platform === "win32" && this.pid > 0) {
        const killer = spawn("taskkill", ["/PID", String(this.pid), "/T", "/F"], {
          shell: false,
          windowsHide: true,
          stdio: "ignore",
        });
        killer.once("error", () => {});
        killer.unref?.();
      }
      this.child.kill("SIGKILL");
    } catch {}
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
      this.forceKillProcessTree();
      return;
    }
    if (
      !frame ||
      typeof frame !== "object" ||
      typeof frame.event !== "string" ||
      !("id" in frame) ||
      typeof frame.id !== "string"
    ) {
      this.forceKillProcessTree();
      return;
    }
    this.healthy = true;
    if (frame.event === "pong" && Array.isArray(frame.capabilities)) {
      this.capabilities = new Set(
        frame.capabilities.filter((c): c is string => typeof c === "string"),
      );
    }
    this.onValidFrame(frame);
    this.pending.get(frame.id)?.onFrame(frame);
  }
}
