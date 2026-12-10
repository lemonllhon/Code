import { StringDecoder } from "node:string_decoder";

const MAX_STDOUT_BYTES = 64 * 1024;
const MAX_STDERR_LINE_LENGTH = 64 * 1024;

type HostStructuredLogLevel = "info" | "warn" | "error";

interface HostStructuredLog {
  level: HostStructuredLogLevel;
  source: string;
  message: string;
}

interface HostLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

interface EmitStructuredLogEntry extends HostStructuredLog {
  timestamp: string;
}

/**
 * stdout 只作无结构化日志时的有界启动回退；stderr 是独立的原生崩溃证据。
 * 曾收到 postMessage 不能证明后续 stderr 都有镜像，否则 V8/native fatal 会被整段丢弃。
 */
export function createHostLogRelay(
  label: string,
  logger: HostLogger,
  emitStructuredLogToRenderer?: (entry: EmitStructuredLogEntry) => void,
) {
  let hasStructuredLog = false;
  let stdout = Buffer.alloc(0);
  let droppedStdoutBytes = 0;
  const stderrDecoder = new StringDecoder("utf8");
  let stderr = "";

  function write(level: HostStructuredLogLevel, ...args: unknown[]): void {
    try {
      logger[level](...args);
    } catch {
      // 崩溃时文件/console sink 也可能失效，诊断异常不能阻断 Main 的 exit 清理。
    }
  }

  function emitStderr(message: string): void {
    write(isNodeWarning(message) ? "warn" : "error", `[host-stderr] (${label}):`, message);
  }

  function consumeStderr(text: string): void {
    stderr += text;
    while (stderr.length > 0) {
      const newline = stderr.indexOf("\n");
      if (newline >= 0 && newline < MAX_STDERR_LINE_LENGTH) {
        const line = stderr.slice(0, newline);
        stderr = stderr.slice(newline + 1);
        emitStderr(line.endsWith("\r") ? line.slice(0, -1) : line);
      } else if (stderr.length >= MAX_STDERR_LINE_LENGTH) {
        // UTF-8 已解码为 UTF-16；分段还需避开代理对，否则写盘会把半个字符变成替换符。
        const last = stderr.charCodeAt(MAX_STDERR_LINE_LENGTH - 1);
        const boundary = MAX_STDERR_LINE_LENGTH - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
        emitStderr(stderr.slice(0, boundary));
        stderr = stderr.slice(boundary);
      } else break;
    }
  }

  function flushPendingStderr(): void {
    if (stderr) {
      const pending = stderr;
      stderr = "";
      emitStderr(pending);
    }
  }

  function flushStdout(): void {
    if (droppedStdoutBytes)
      write("warn", `[host-stdout] (${label}): truncated startup fallback`, {
        droppedBytes: droppedStdoutBytes,
      });
    if (stdout.length) write("info", `[host-stdout] (${label}):`, stdout.toString("utf8"));
    stdout = Buffer.alloc(0);
    droppedStdoutBytes = 0;
  }

  return {
    onStdout(message: string | Buffer): void {
      if (hasStructuredLog) return;
      const bytes = typeof message === "string" ? Buffer.from(message) : message;
      const tail = bytes.subarray(Math.max(0, bytes.length - MAX_STDOUT_BYTES));
      const overflow = Math.max(0, stdout.length + tail.length - MAX_STDOUT_BYTES);
      droppedStdoutBytes += bytes.length - tail.length + overflow;
      stdout = Buffer.concat([stdout.subarray(overflow), tail]);
    },

    onStderr(message: string | Buffer): void {
      const bytes = typeof message === "string" ? Buffer.from(message) : message;
      for (let offset = 0; offset < bytes.length; offset += MAX_STDERR_LINE_LENGTH)
        consumeStderr(stderrDecoder.write(bytes.subarray(offset, offset + MAX_STDERR_LINE_LENGTH)));
    },

    onStructuredLog(entry: HostStructuredLog): void {
      hasStructuredLog = true;
      stdout = Buffer.alloc(0);
      droppedStdoutBytes = 0;
      const structuredEntry = {
        ...entry,
        timestamp: new Date().toLocaleTimeString(undefined, {
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }),
      } satisfies EmitStructuredLogEntry;
      write(entry.level, `[host-log] (${label}) [${entry.source}] ${entry.message}`);
      try {
        emitStructuredLogToRenderer?.(structuredEntry);
      } catch {
        // Renderer 已关闭时不能影响进程诊断和窗口恢复。
      }
    },

    flushStdout,
    flushStderr(): void {
      consumeStderr(stderrDecoder.end());
      flushPendingStderr();
    },
    flushRawLogs(): void {
      // exit 可先于管道尾部到达；只冲刷已解码正文，UTF-8 残字节留给 stream end。
      flushPendingStderr();
      flushStdout();
    },
  };
}

function isNodeWarning(message: string): boolean {
  return /^(?:\(node:\d+\)\s+(?:ExperimentalWarning|DeprecationWarning|Warning):|\(Use .*--trace-(?:warnings|deprecation))/u.test(
    message.trimStart(),
  );
}
