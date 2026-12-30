import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES,
  parseAssistantBridgeLine,
  type AssistantToHostMessage,
  type DesktopAssistantBridgeErrorCode,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";

export interface AssistantBridgeTransport {
  readonly pid: number | null;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  send(message: HostToAssistantMessage): boolean;
  shutdown(
    reason: Extract<HostToAssistantMessage, { type: "host.shutdown" }>["reason"],
    waitTimeoutMs?: number,
  ): Promise<void>;
  kill(): void;
}

export interface SpawnAssistantBridgeOptions {
  binaryPath: string;
  nonce: string;
  extraArgs?: string[];
  extraEnv?: Record<string, string>;
  onMessage(message: AssistantToHostMessage): void;
  onProtocolError(error: { code: DesktopAssistantBridgeErrorCode; message: string }): void;
  onExit(info: { code: number | null; signal: NodeJS.Signals | null; expected: boolean }): void;
}

/**
 * 父子进程私有 stdio NDJSON 传输层。
 *
 * - 只透传最小必需环境，禁止将 Helper 凭据、RPC 令牌或通用进程秘密继承给助手子进程；
 * - 在缓冲前即按 64 KiB 截断超长行，防止异常子进程打爆主进程内存；
 * - 显式跟踪 expectedShutdown，确保意外崩溃触发清理而正常关闭不误报。
 */
export function spawnAssistantBridgeProcess(
  options: SpawnAssistantBridgeOptions,
): AssistantBridgeTransport {
  const safeEnv: Record<string, string> = {};
  for (const key of [
    "PATH",
    "Path",
    "SYSTEMROOT",
    "SystemRoot",
    "COMSPEC",
    "ComSpec",
    "HOME",
    "USERPROFILE",
    "TEMP",
    "TMP",
  ]) {
    const value = process.env[key];
    if (typeof value === "string") safeEnv[key] = value;
  }
  if (options.extraEnv) {
    for (const [k, v] of Object.entries(options.extraEnv)) safeEnv[k] = v;
  }

  const child: ChildProcessWithoutNullStreams = spawn(
    options.binaryPath,
    ["--bridge-stdio", "--nonce", options.nonce, ...(options.extraArgs ?? [])],
    {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: safeEnv,
    },
  );

  let expectedShutdown = false;
  let closed = false;
  const pendingChunks: Buffer[] = [];
  let pendingBytes = 0;
  let discardingOversized = false;

  const dispatchLine = (rawBuffer: Buffer) => {
    const line = rawBuffer.toString("utf8").replace(/\r$/u, "");
    if (!line) return;
    const parsed = parseAssistantBridgeLine(line, "assistantToHost");
    if (parsed.ok) {
      options.onMessage(parsed.message);
    } else {
      options.onProtocolError({ code: parsed.code, message: parsed.message });
    }
  };

  child.stdout.on("data", (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.length) {
      const nl = chunk.indexOf(0x0a, offset);
      const slice = nl === -1 ? chunk.subarray(offset) : chunk.subarray(offset, nl);
      if (!discardingOversized) {
        if (pendingBytes + slice.length > DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES + 1) {
          discardingOversized = true;
          pendingChunks.length = 0;
          pendingBytes = 0;
        } else if (slice.length > 0) {
          pendingChunks.push(slice);
          pendingBytes += slice.length;
        }
      }
      if (nl === -1) break;
      if (discardingOversized) {
        discardingOversized = false;
        options.onProtocolError({
          code: "frame_too_large",
          message: "Assistant bridge line exceeded 64 KiB limit",
        });
      } else {
        const lineBuf = Buffer.concat(pendingChunks, pendingBytes);
        pendingChunks.length = 0;
        pendingBytes = 0;
        dispatchLine(lineBuf);
      }
      offset = nl + 1;
    }
  });

  // 丢弃 stderr 避免缓冲区写满阻塞子进程；不将未脱敏 stderr 转发至业务事件面。
  child.stderr.resume();
  child.stdin.on("error", () => {
    // 子进程已退出时写入 EPIPE 由 exit 边界统一处理。
  });

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    let settled = false;
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      closed = true;
      resolve({ code, signal });
      options.onExit({ code, signal, expected: expectedShutdown });
    };
    child.once("close", (code, signal) => finish(code, signal));
    child.once("error", () => finish(null, null));
  });

  function send(message: HostToAssistantMessage): boolean {
    if (closed || child.stdin.destroyed || !child.stdin.writable) return false;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch (_writeFailed) {
      // 管道已关闭时由 exit/disconnect 路径处理失效，不向主进程抛出未捕获异常。
      void _writeFailed;
      return false;
    }
  }

  function kill(): void {
    expectedShutdown = true;
    if (!closed) {
      try {
        child.kill();
      } catch (_alreadyExited) {
        // 子进程并发退出时忽略 ESRCH。
        void _alreadyExited;
      }
    }
  }

  async function shutdown(
    reason: Extract<HostToAssistantMessage, { type: "host.shutdown" }>["reason"],
    waitTimeoutMs = 1_500,
  ): Promise<void> {
    expectedShutdown = true;
    if (closed) return;
    send({ type: "host.shutdown", reason });
    try {
      child.stdin.end();
    } catch (_stdinClosed) {
      // stdin 已关闭时直接等待进程退出。
      void _stdinClosed;
    }
    const timer = setTimeout(() => {
      if (!closed) kill();
    }, waitTimeoutMs);
    timer.unref?.();
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get pid() {
      return typeof child.pid === "number" && child.pid > 0 ? child.pid : null;
    },
    exited,
    send,
    shutdown,
    kill,
  };
}
