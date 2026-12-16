import type { GitChangeSourceId, GitIdentity, GitRepositorySummary } from "@lcode/shared";
import type { GitPaneDataset, GitPaneRepositoryState, GitPaneSection } from "./useGitRepository.js";

const MAX_CACHED_GIT_REPOSITORIES = 20;
const cachedRepositoryStateByKey = new Map<string, GitPaneRepositoryState>();
const gitRepositoryCacheListeners = new Set<() => void>();

function notifyGitRepositoryCacheListeners(): void {
  for (const listener of gitRepositoryCacheListeners) {
    listener();
  }
}

export function subscribeGitRepositoryCache(listener: () => void): () => void {
  gitRepositoryCacheListeners.add(listener);
  return () => {
    gitRepositoryCacheListeners.delete(listener);
  };
}

export function peekCachedGitBranch(cacheKey: string): string | null {
  const entry = cachedRepositoryStateByKey.get(cacheKey);
  if (!entry || !entry.summary.isRepository) {
    return null;
  }
  const branch = entry.summary.branchName?.trim() ?? "";
  return branch.length > 0 ? branch : null;
}

export const EMPTY_GIT_IDENTITY: GitIdentity = {
  userName: null,
  userEmail: null,
  nameSource: null,
  emailSource: null,
  scopeLabel: null,
};

function sumSectionCount(sections: readonly GitPaneSection[]): number {
  return sections.reduce((count, section) => count + section.changes.length, 0);
}

export function createEmptyGitDataset(id: GitChangeSourceId, readonly: boolean): GitPaneDataset {
  return {
    id,
    readonly,
    sections: [],
    comparisonLabel: null,
    turnIndex: null,
  };
}

export function buildGitSourceOptions(datasets: Record<GitChangeSourceId, GitPaneDataset>) {
  return [
    {
      id: "unstaged" as const,
      count: sumSectionCount(datasets.unstaged.sections),
      readonly: false,
      disabled: false,
    },
    {
      id: "staged" as const,
      count: sumSectionCount(datasets.staged.sections),
      readonly: false,
      disabled: false,
    },
    {
      id: "branch" as const,
      count: sumSectionCount(datasets.branch.sections),
      readonly: true,
      disabled: false,
      comparisonLabel: datasets.branch.comparisonLabel,
    },
    {
      id: "last-turn" as const,
      count: sumSectionCount(datasets["last-turn"].sections),
      readonly: true,
      disabled: false,
    },
  ];
}

export function createInitialGitRepositoryState(
  workspacePath: string,
  options?: {
    workspaceKey?: string;
    loading?: boolean;
    error?: string | null;
    revision?: number;
  },
): GitPaneRepositoryState {
  const summary: GitRepositorySummary = {
    workspacePath,
    repoRoot: workspacePath,
    workspaceInRepoPath: ".",
    autoRefreshWatchPaths: [],
    branchName: null,
    trackingBranchName: null,
    headRefType: "branch",
    ahead: 0,
    behind: 0,
    isDirty: false,
    isGitAvailable: false,
    isRepository: false,
  };
  const datasets: Record<GitChangeSourceId, GitPaneDataset> = {
    unstaged: createEmptyGitDataset("unstaged", false),
    staged: createEmptyGitDataset("staged", false),
    branch: createEmptyGitDataset("branch", true),
    "last-turn": createEmptyGitDataset("last-turn", true),
  };
  return {
    workspaceKey: options?.workspaceKey ?? workspacePath,
    summary,
    identity: EMPTY_GIT_IDENTITY,
    placeholder: { enabled: false },
    loading: options?.loading ?? true,
    error: options?.error ?? null,
    revision: options?.revision ?? 0,
    sourceOptions: buildGitSourceOptions(datasets),
    datasets,
  };
}

/**
 * 根因：切会话/切工作区时 useGitRepository 短暂卸载或 workspacePath 闪变为 "" 会把仓库状态重置为
 * isRepository=false，随后等待新一轮 gitService.refresh（100–300ms）再弹出「Git 工具」卡片并左移正文 168px。
 * 修复依据：按 (remoteSessionId, workspaceKey, workspacePath) 严格隔离地缓存上次已就绪只读快照，
 * 切回已知目录时首帧同步回填（后台照常刷新），绝不跨工作区/跨 worktree/跨远端串台。
 */
export function buildGitRepositoryCacheKey(params: {
  remoteSessionId?: string | null;
  workspaceKey: string;
  workspacePath: string;
}): string {
  const endpoint = params.remoteSessionId?.trim() || "__local__";
  return `${endpoint}\0${params.workspaceKey}\0${params.workspacePath}`;
}

export function getCachedGitRepositoryState(cacheKey: string): GitPaneRepositoryState | undefined {
  const entry = cachedRepositoryStateByKey.get(cacheKey);
  if (!entry) return undefined;
  // LRU 刷新活跃顺序，避免活跃项目被旧访问挤出缓存。
  cachedRepositoryStateByKey.delete(cacheKey);
  cachedRepositoryStateByKey.set(cacheKey, entry);
  return entry;
}

export function setCachedGitRepositoryState(cacheKey: string, state: GitPaneRepositoryState): void {
  if (!state.summary.workspacePath || state.revision <= 0 || state.error !== null) return;
  const previousBranch = cachedRepositoryStateByKey.get(cacheKey)?.summary.branchName ?? null;
  const previousIsRepo = cachedRepositoryStateByKey.get(cacheKey)?.summary.isRepository ?? false;
  cachedRepositoryStateByKey.delete(cacheKey);
  cachedRepositoryStateByKey.set(cacheKey, state);
  if (cachedRepositoryStateByKey.size > MAX_CACHED_GIT_REPOSITORIES) {
    const oldestKey = cachedRepositoryStateByKey.keys().next().value;
    if (oldestKey !== undefined) cachedRepositoryStateByKey.delete(oldestKey);
  }
  if (
    previousBranch !== state.summary.branchName ||
    previousIsRepo !== state.summary.isRepository
  ) {
    notifyGitRepositoryCacheListeners();
  }
}

export function clearGitRepositoryCache(): void {
  const hadEntries = cachedRepositoryStateByKey.size > 0;
  cachedRepositoryStateByKey.clear();
  if (hadEntries) {
    notifyGitRepositoryCacheListeners();
  }
}
