import { mkdir, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { formatTimestamp, resolveLCodeRuntimeEnv } from "@lcode/shared";
import { createDailyDiagnosticQueue, formatLocalDiagnosticDay } from "@lcode/shared/node";
import { cleanupDesktopDiagnostics } from "./logRetention.js";
import { getAppConfigDir, maybeThrowInjectedFsFault } from "@lcode/services/desktop-main";

function getLogDir() {
  const e2eLogDir =
    process.env.LCODE_ENV === "test" ? process.env.LCODE_E2E_RUNTIME_LOG_DIR?.trim() : undefined;
  if (e2eLogDir) {
    return e2eLogDir;
  }
  return join(getAppConfigDir(), "logs");
}

const fileQueues = new Map<string, ReturnType<typeof createDailyDiagnosticQueue>>();

function getFileQueue(logDir: string, appConfigDir: string) {
  const key = JSON.stringify([logDir, appConfigDir]);
  let queue = fileQueues.get(key);
  if (!queue) {
    queue = createDailyDiagnosticQueue({
      cleanup: async (now) => {
        const result = await cleanupDesktopDiagnostics({ appConfigDir, logDir, now });
        if (result.failedFiles.length) {
          safeConsoleWrite(
            "warn",
            "[log-retention] failed to delete old diagnostic files:",
            result.failedFiles,
          );
        }
        return result.failedFiles.length === 0;
      },
    });
    fileQueues.set(key, queue);
  }
  return queue;
}

type LogLevel = "debug" | "info" | "warn" | "error";

function isBrokenPipeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "EPIPE"
  );
}

function ignoreBrokenPipeStreamError(error: Error): void {
  // WDIO / dev runner 结束后可能先关闭 stdout/stderr 管道，随后主进程日志还在刷新。
  // stream error 是异步事件，try/catch 包 console.log 不一定兜得住；这里统一吞掉 EPIPE。
  if (!isBrokenPipeError(error)) {
    throw error;
  }
}

process.stdout.on("error", ignoreBrokenPipeStreamError);
process.stderr.on("error", ignoreBrokenPipeStreamError);

function safeConsoleWrite(level: LogLevel, ...args: unknown[]): void {
  const consoleFn =
    level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  try {
    consoleFn(...args);
  } catch (error) {
    // dev 脚本或父终端退出后，Electron main 的 stdout/stderr 管道可能已关闭。
    // 这时 console.* 会抛 EPIPE，不能让日志输出反过来杀掉主进程；文件日志仍会继续写入。
    if (!isBrokenPipeError(error)) {
      throw error;
    }
  }
}

export function serializeDiagnosticLogArg(arg: unknown): string {
  if (typeof arg === "string") {
    return arg;
  }
  return JSON.stringify(arg, (_key, value: unknown) => {
    if (value instanceof Error) {
      const code = (value as NodeJS.ErrnoException).code;
      return {
        name: value.name,
        message: value.message,
        ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
        ...(value.stack ? { stack: value.stack } : {}),
      };
    }
    return value;
  });
}

/**
 * 修复原因：打包后的 Electron 主进程中 `process.env.NODE_ENV` 为 `undefined`，
 * 旧判据 `process.env.NODE_ENV !== "production"` 在正式安装包下恒为 `true`，导致高频 debug 全部落盘。
 * 统一改为与 `createServiceLogger` 一致的 `LCODE_RUNTIME_ENV === "development"` 门禁。
 */
export function isMainDebugLogEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveLCodeRuntimeEnv(env) === "development";
}

function write(level: LogLevel, source: string, ...args: unknown[]) {
  const now = new Date();
  const ts = formatTimestamp(now);
  const pid = process.pid;
  const message = args.map((a) => serializeDiagnosticLogArg(a)).join(" ");
  const line = `[${ts}] [${level}] [pid:${pid}] [${source}] ${message}\n`;
  const logDir = getLogDir();
  const filePath = join(logDir, `${formatLocalDiagnosticDay(now)}.log`);

  // 同时保留 console 输出，方便开发调试；console 也加时间戳和 PID，与文件格式对齐
  safeConsoleWrite(level, `[${ts}] [pid:${pid}] [${source}]`, ...args);

  // 原来只在启动清理，长驻进程跨天会继续累积；首写和换日必须在同一个 IO 队列先清后写。
  void getFileQueue(logDir, getAppConfigDir())
    .run(async () => {
      await mkdir(logDir, { recursive: true });
      maybeThrowInjectedFsFault({ operation: "appendFile", path: filePath });
      await appendFile(filePath, line);
    })
    .catch(() => {
      // 日志写入失败不应影响应用运行
    });
}

/**
 * main 进程日志，默认写入 ~/.lcode/v2/logs/YYYY-MM-DD.log；E2E 测试使用 worker 专属目录。
 * 同时保留 console 输出方便开发调试
 */
export const logger = {
  flush: async () => {
    await Promise.all([...fileQueues.values()].map((queue) => queue.flush()));
  },
  // 高频 browser/CDP 等协议细节只在本地开发记录，避免生产日志量与命令流同数量级。
  debug: (...args: unknown[]) => {
    if (isMainDebugLogEnabled()) {
      write("debug", "main", ...args);
    }
  },
  info: (...args: unknown[]) => write("info", "main", ...args),
  warn: (...args: unknown[]) => write("warn", "main", ...args),
  error: (...args: unknown[]) => write("error", "main", ...args),

  /** renderer 日志通过 IPC 传入后调用此方法写入同一文件 */
  fromRenderer: (level: LogLevel, args: unknown[]) => write(level, "renderer", ...args),
};
