import { basename } from "node:path";
import type { Logger } from "@lcode/contracts";
import { cleanupDiagnosticFiles, formatLocalDiagnosticDay } from "@lcode/shared/node";

export const LOG_RETENTION_DAYS = 1;
export const LOG_CLEANUP_STARTUP_DELAY_MS = 0;
export const formatLocalLogDate = formatLocalDiagnosticDay;

export interface LogRetentionCleanupOptions {
  logDir: string;
  logger?: Logger;
  now?: Date;
}

export interface LogRetentionCleanupResult {
  cutoffDate: string;
  deletedFiles: string[];
  failedFiles: string[];
  retentionDays: number;
  scannedFiles: number;
  status: "completed" | "failed";
}

export interface LogRetentionTimer {
  unref?(): void;
}

export interface LogRetentionScheduleOptions extends Omit<LogRetentionCleanupOptions, "now"> {
  delayMs?: number;
  now?: () => Date;
  setTimeout?: (callback: () => void, delayMs: number) => LogRetentionTimer;
}

export async function cleanupLogRetention(
  options: LogRetentionCleanupOptions,
): Promise<LogRetentionCleanupResult> {
  const now = options.now ?? new Date();
  // 与桌面复用同一异步清理边界，避免 CLI 跟随目录链接或被旧的可配置保留天数绕过。
  const cleaned = await cleanupDiagnosticFiles({ directory: options.logDir, now });
  const result: LogRetentionCleanupResult = {
    ...cleaned,
    deletedFiles: cleaned.deletedFiles.map((file) => basename(file)),
    failedFiles: cleaned.failedFiles.map((file) => basename(file)),
    cutoffDate: formatLocalLogDate(now),
    retentionDays: LOG_RETENTION_DAYS,
    status: cleaned.failedFiles.length ? "failed" : "completed",
  };
  if (result.status === "failed") {
    options.logger?.warn("Log retention cleanup failed", {
      event: "log.retention.cleanup.failed",
      failedFiles: result.failedFiles,
      logDir: options.logDir,
      module: "adapters.logging",
      status: "failed",
    });
  }
  return result;
}

export function scheduleLogRetentionCleanup(
  options: LogRetentionScheduleOptions,
): LogRetentionTimer {
  const scheduleTimer =
    options.setTimeout ??
    ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs));
  const timer = scheduleTimer(() => {
    void cleanupLogRetention({
      logDir: options.logDir,
      logger: options.logger,
      now: options.now?.(),
    });
  }, options.delayMs ?? LOG_CLEANUP_STARTUP_DELAY_MS);
  timer.unref?.();
  return timer;
}
