import type { GitResolvedRepository, GitStatusEntry } from "./gitCliTypes.js";

const DEFAULT_REPOSITORY_RESOLUTION_TTL_MS = 15_000;

interface CachedRepositoryResolution {
  resolution: GitResolvedRepository;
  expiresAt: number;
}

export interface RepositoryResolutionCache {
  get(workspacePath: string, now?: number): GitResolvedRepository | undefined;
  set(workspacePath: string, resolution: GitResolvedRepository, now?: number): void;
  delete(workspacePath: string): void;
}

/**
 * 根因：gitCliRepo.resolveRepository 仅做并发在途复用，每次 git.refresh 都重新拉起 `git rev-parse`
 * 子进程（Windows 实测 ~41ms/次，72 分钟累计 ~399 次）。
 * 修复依据：对已确认有效的仓库保留短时 TTL 缓存；非仓库/不可用结果不缓存（确保 `git init` 立即生效），
 * 并在显式 invalidate() 或 `git status` 失败时立即驱逐，避免返回过期仓库路径。
 */
export function createRepositoryResolutionCache(
  ttlMs: number = DEFAULT_REPOSITORY_RESOLUTION_TTL_MS,
): RepositoryResolutionCache {
  const entries = new Map<string, CachedRepositoryResolution>();
  return {
    get(workspacePath: string, now: number = Date.now()): GitResolvedRepository | undefined {
      const entry = entries.get(workspacePath);
      if (!entry) return undefined;
      if (now >= entry.expiresAt) {
        entries.delete(workspacePath);
        return undefined;
      }
      return entry.resolution;
    },
    set(workspacePath: string, resolution: GitResolvedRepository, now: number = Date.now()): void {
      if (!resolution.isGitAvailable || !resolution.isRepository || ttlMs <= 0) {
        entries.delete(workspacePath);
        return;
      }
      entries.set(workspacePath, { resolution, expiresAt: now + ttlMs });
    },
    delete(workspacePath: string): void {
      entries.delete(workspacePath);
    },
  };
}

/**
 * 根因：getStatus 过去无条件并行拉起 `diff --cached --numstat` 与 `diff --numstat`，
 * 即使工作区干净或无暂存改动也要额外启动 2 个 `git.exe` 子进程。
 * 修复依据：先解析 `git status --porcelain=v2 -z` 条目，按实际暂存/未暂存已跟踪改动决定是否查询 numstat。
 */
export function planStatusNumstatQueries(entries: readonly GitStatusEntry[]): {
  needStaged: boolean;
  needUnstaged: boolean;
} {
  let needStaged = false;
  let needUnstaged = false;
  for (const entry of entries) {
    if (entry.isUntracked) continue;
    if (entry.isConflicted) {
      return { needStaged: true, needUnstaged: true };
    }
    if (entry.x !== null && entry.x !== "." && entry.x !== " ") {
      needStaged = true;
    }
    if (entry.y !== null && entry.y !== "." && entry.y !== " ") {
      needUnstaged = true;
    }
    if (needStaged && needUnstaged) {
      return { needStaged: true, needUnstaged: true };
    }
  }
  return { needStaged, needUnstaged };
}
