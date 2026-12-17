import { lstat, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "../deps.js";

export const GIT_TURN_SCRATCH_PREFIX = "lcode-git-turn-";
export const DEFAULT_STALE_SCRATCH_MAX_AGE_MS = 60 * 60 * 1_000;
const DEFAULT_MAX_STALE_DELETES_PER_SWEEP = 64;
const DEFAULT_REMOVE_MAX_ATTEMPTS = 4;
const DEFAULT_REMOVE_BASE_DELAY_MS = 25;
const TRANSIENT_WINDOWS_REMOVE_CODES = new Set(["EACCES", "EBUSY", "ENOTEMPTY", "EPERM"]);

let staleScratchSweepScheduled = false;

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    const timer = setTimeout(resolvePromise, ms);
    timer.unref?.();
  });
}

function readErrnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null
    ? (error as NodeJS.ErrnoException).code
    : undefined;
}

/**
 * 原因：Windows 下子进程退出或杀毒软件扫描后的数十毫秒内，临时目录句柄可能短暂处于 EBUSY / EPERM / ENOTEMPTY，
 * 单次 rm 失败被吞掉后会把 lcode-git-turn-* 永久留在系统盘 Temp 目录。
 * 修复依据：对瞬态句柄占用错误执行有界指数退避重试，最终仍失败时记录结构化 debug 诊断。
 */
export async function removeGitTurnScratchDir(
  dir: string,
  options?: {
    baseDelayMs?: number;
    logger?: Logger;
    maxAttempts?: number;
  },
): Promise<boolean> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? DEFAULT_REMOVE_MAX_ATTEMPTS);
  const baseDelayMs = Math.max(5, options?.baseDelayMs ?? DEFAULT_REMOVE_BASE_DELAY_MS);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await rm(dir, { force: true, recursive: true });
      return true;
    } catch (error: unknown) {
      const code = readErrnoCode(error);
      if (code === "ENOENT") {
        return true;
      }
      if (code && TRANSIENT_WINDOWS_REMOVE_CODES.has(code) && attempt < maxAttempts) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        continue;
      }
      options?.logger?.debug("Failed to remove git turn shadow scratch directory", {
        attempt,
        errorCode: code ?? "UNKNOWN",
        event: "turn.git_shadow.cleanup_failed",
        module: "core.runtime",
      });
      return false;
    }
  }
  return false;
}

/**
 * 回收进程异常强退或历史版本遗留在系统临时目录中的超龄 lcode-git-turn-* 目录。
 * 严格使用 lstat 跳过符号链接，且只清理超过 maxAgeMs（默认 1 小时）的陈旧目录。
 */
export async function sweepStaleGitTurnScratchDirs(options?: {
  logger?: Logger;
  maxAgeMs?: number;
  maxDeletes?: number;
  nowMs?: number;
  tempRoot?: string;
}): Promise<number> {
  const tempRoot = options?.tempRoot ?? tmpdir();
  const maxAgeMs = Math.max(1_000, options?.maxAgeMs ?? DEFAULT_STALE_SCRATCH_MAX_AGE_MS);
  const maxDeletes = Math.max(1, options?.maxDeletes ?? DEFAULT_MAX_STALE_DELETES_PER_SWEEP);
  const nowMs = options?.nowMs ?? Date.now();

  let entries;
  try {
    entries = await readdir(tempRoot, { withFileTypes: true });
  } catch (readTempDirIgnored) {
    // 临时根目录不可读时静默跳过后台回收，不影响主会话执行。
    void readTempDirIgnored;
    return 0;
  }

  let reclaimed = 0;
  for (const entry of entries) {
    if (reclaimed >= maxDeletes) break;
    if (!entry.name.startsWith(GIT_TURN_SCRATCH_PREFIX)) continue;

    const fullPath = join(tempRoot, entry.name);
    let stats;
    try {
      stats = await lstat(fullPath);
    } catch (statCandidateIgnored) {
      // 并发进程已清理该临时目录时直接跳过。
      void statCandidateIgnored;
      continue;
    }

    if (!stats.isDirectory() || stats.isSymbolicLink()) continue;
    if (nowMs - stats.mtimeMs < maxAgeMs) continue;

    const removed = await removeGitTurnScratchDir(fullPath, {
      logger: options?.logger,
      maxAttempts: 2,
    });
    if (removed) {
      reclaimed += 1;
    }
  }

  if (reclaimed > 0) {
    options?.logger?.info("Reclaimed stale git turn shadow temporary directories", {
      count: reclaimed,
      event: "turn.git_shadow.stale_reclaimed",
      module: "core.runtime",
    });
  }
  return reclaimed;
}

export function scheduleOnceStaleGitTurnScratchSweep(logger?: Logger): void {
  if (staleScratchSweepScheduled) return;
  staleScratchSweepScheduled = true;
  const timer = setTimeout(() => {
    void sweepStaleGitTurnScratchDirs({ logger });
  }, 250);
  timer.unref?.();
}

export function resetStaleGitTurnScratchSweepForTesting(): void {
  staleScratchSweepScheduled = false;
}
