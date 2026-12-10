/* eslint-disable max-lines */
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  GitBranchComparison,
  GitChangeSectionId,
  GitChangeSourceId,
  GitDiffResult,
  GitFileChange,
  GitIdentity,
  GitRepositorySummary,
} from "@lcode/shared";
import { createGitRefreshScheduler } from "./gitRefreshScheduler.js";
import {
  buildGitRepositoryCacheKey,
  buildGitSourceOptions,
  createEmptyGitDataset,
  createInitialGitRepositoryState,
  EMPTY_GIT_IDENTITY,
  getCachedGitRepositoryState,
  setCachedGitRepositoryState,
} from "./gitRepositoryCache.js";
import { logger } from "@/shared/lib/logger.js";
import { shouldEnableWorkspaceRpc } from "@/features/app-shell/model/workspaceRpcAvailability.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useResolvedRemoteWorkspaceSessionId } from "@/features/remote-connection/hooks/useResolvedRemoteWorkspaceSessionId.js";

type GitRepositorySourceId = Extract<GitChangeSourceId, "unstaged" | "staged" | "branch">;

interface RepositoryDatasets {
  unstaged: GitPaneDataset;
  staged: GitPaneDataset;
  branch: GitPaneDataset;
}

const EMPTY_BRANCH_COMPARISON: GitBranchComparison = {
  baseRef: null,
  headRef: null,
  comparisonLabel: null,
  changes: [],
};

interface GitLiveDataRefreshInput {
  workspacePath: string;
  workspaceKey: string;
  includeExtendedData: boolean;
  refreshToken: string | number | boolean | null;
  workspaceRpcEnabled: boolean;
}

export interface GitPaneFileChange extends GitFileChange {
  diff: GitDiffResult | null;
}

/** @lintignore useSessionGitLastTurn 的公开返回类型间接引用它，声明生成必须保留导出。 */
export interface GitPaneSection {
  id: GitChangeSectionId;
  changes: GitPaneFileChange[];
}

export interface GitPaneDataset {
  id: GitChangeSourceId;
  readonly: boolean;
  sections: GitPaneSection[];
  comparisonLabel?: string | null;
  error?: string | null;
  turnIndex?: number | null;
  loading?: boolean;
  isSelectedTurn?: boolean;
}

interface GitPaneSourceOption {
  id: GitChangeSourceId;
  count: number;
  readonly: boolean;
  disabled: boolean;
  comparisonLabel?: string | null;
}

export interface GitPaneRepositoryState {
  workspaceKey: string;
  summary: GitRepositorySummary;
  identity: GitIdentity;
  placeholder: {
    enabled: boolean;
  };
  loading: boolean;
  error: string | null;
  revision: number;
  sourceOptions: GitPaneSourceOption[];
  datasets: Record<GitChangeSourceId, GitPaneDataset>;
}

export function getWorkspaceGitSummary(
  state: Pick<GitPaneRepositoryState, "workspaceKey" | "summary" | "error" | "revision">,
  workspacePath: string,
  workspaceIdentity?: string,
): GitRepositorySummary | null | undefined {
  // 草稿与运行中会话可能分属不同 checkout；初始空值和上个目标的快照都不能决定新草稿的执行位置。
  if (
    !workspacePath ||
    state.revision === 0 ||
    state.workspaceKey !== (workspaceIdentity?.trim() || workspacePath) ||
    state.summary.workspacePath !== workspacePath
  )
    return undefined;
  return state.error === null ? state.summary : null;
}

const SECTION_ORDER_BY_SOURCE: Record<GitRepositorySourceId, readonly GitChangeSectionId[]> = {
  unstaged: ["unstaged", "untracked", "conflicted"],
  staged: ["staged"],
  branch: ["branch"],
};

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }

  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }

  return String(error);
}

function toPaneFileChange(
  change: GitFileChange,
  diff: GitDiffResult | null = null,
): GitPaneFileChange {
  return {
    ...change,
    diff,
  };
}

function buildSectionsForSource(
  sourceId: GitRepositorySourceId,
  changes: GitFileChange[],
): GitPaneSection[] {
  const grouped = new Map<GitChangeSectionId, GitPaneFileChange[]>();
  for (const change of changes) {
    const sectionChanges = grouped.get(change.section) ?? [];
    sectionChanges.push(toPaneFileChange(change));
    grouped.set(change.section, sectionChanges);
  }

  return SECTION_ORDER_BY_SOURCE[sourceId]
    .map((sectionId) => {
      const sectionChanges = grouped.get(sectionId);
      if (!sectionChanges || sectionChanges.length === 0) {
        return null;
      }

      sectionChanges.sort((left, right) =>
        left.workspaceRelativePath.localeCompare(right.workspaceRelativePath),
      );

      return {
        id: sectionId,
        changes: sectionChanges,
      };
    })
    .filter((section): section is GitPaneSection => Boolean(section));
}

function buildRepositoryDatasets(options: {
  unstagedChanges: GitFileChange[];
  stagedChanges: GitFileChange[];
  branchComparison: GitBranchComparison;
  branchComparisonError?: string;
}): RepositoryDatasets {
  return {
    unstaged: {
      id: "unstaged",
      readonly: false,
      sections: buildSectionsForSource("unstaged", options.unstagedChanges),
    },
    staged: {
      id: "staged",
      readonly: false,
      sections: buildSectionsForSource("staged", options.stagedChanges),
    },
    branch: {
      id: "branch",
      readonly: true,
      sections: buildSectionsForSource("branch", options.branchComparison.changes),
      comparisonLabel: options.branchComparison.comparisonLabel,
      error: options.branchComparisonError ?? null,
    },
  };
}

function shouldRefreshLiveGitData(
  previous: GitLiveDataRefreshInput | null,
  next: GitLiveDataRefreshInput,
): boolean {
  if (!next.workspaceRpcEnabled) {
    return false;
  }

  if (!previous || !previous.workspaceRpcEnabled) {
    return true;
  }

  if (previous.workspacePath !== next.workspacePath) {
    return true;
  }

  if (previous.workspaceKey !== next.workspaceKey) {
    return true;
  }

  if (previous.refreshToken !== next.refreshToken) {
    return true;
  }

  // 关键业务逻辑：Git pane 关闭时不应该因为“少拿 branch/identity”反向触发一轮真实 Git。
  // 只有从关闭 -> 打开时，才补拉扩展数据；task/last-turn 的切换则只走本地数据重组。
  return !previous.includeExtendedData && next.includeExtendedData;
}

export function useGitRepository(options: {
  enabled?: boolean;
  workspacePath: string;
  activeTaskId: string | null;
  lastTurnDataset?: GitPaneDataset;
  includeExtendedData?: boolean;
  refreshToken?: string | number | boolean | null;
  remoteSessionId?: string | null;
  remoteTarget?: unknown;
  workspaceIdentity?: string | null;
}): GitPaneRepositoryState {
  const {
    workspacePath,
    includeExtendedData = false,
    refreshToken = null,
    remoteSessionId: preferredRemoteSessionId = null,
    remoteTarget,
    workspaceIdentity = null,
  } = options;
  const { gitService } = useServices();
  const remoteSessionId = useResolvedRemoteWorkspaceSessionId(
    workspacePath,
    preferredRemoteSessionId,
    workspaceIdentity,
    remoteTarget,
  );
  const workspaceRpcEnabled =
    options.enabled !== false &&
    Boolean(workspacePath) &&
    shouldEnableWorkspaceRpc({
      workspaceIdentity,
      remoteSessionId,
      remoteTarget,
    });
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const cacheKey = buildGitRepositoryCacheKey({ remoteSessionId, workspaceKey, workspacePath });
  const [repositoryState, setRepositoryState] = useState<GitPaneRepositoryState>(
    () =>
      (workspaceRpcEnabled ? getCachedGitRepositoryState(cacheKey) : undefined) ??
      createInitialGitRepositoryState(workspacePath, { workspaceKey }),
  );
  const revisionRef = useRef(repositoryState.revision);
  const lastLiveRefreshInputRef = useRef<GitLiveDataRefreshInput | null>(null);
  const schedulerRef = useRef<ReturnType<typeof createGitRefreshScheduler> | null>(null);

  useEffect(() => {
    lastLiveRefreshInputRef.current = null;
    if (!workspaceRpcEnabled) {
      setRepositoryState(
        createInitialGitRepositoryState(workspacePath, { workspaceKey, loading: false }),
      );
      return;
    }
    const cached = getCachedGitRepositoryState(cacheKey);
    if (cached) {
      revisionRef.current = Math.max(revisionRef.current, cached.revision);
      setRepositoryState(cached);
    }
    const scheduler = createGitRefreshScheduler({
      minIntervalMs: 400, // 合并高频文件事件突发；首次读取与 extended=true 零延迟直通。
      read: (extended: boolean) =>
        gitService.refresh({
          workspacePath,
          includeIdentity: extended,
          includeBranchComparison: extended,
        }),
      onStart: () =>
        setRepositoryState((current) => {
          const base =
            current.workspaceKey === workspaceKey && current.summary.workspacePath === workspacePath
              ? current
              : getCachedGitRepositoryState(cacheKey);
          return base
            ? { ...base, loading: true }
            : createInitialGitRepositoryState(workspacePath, { workspaceKey });
        }),
      onResult: ({
        summary,
        identity,
        unstagedChanges,
        stagedChanges,
        branchComparison,
        branchComparisonError,
      }) => {
        const datasets = {
          ...buildRepositoryDatasets({
            unstagedChanges,
            stagedChanges,
            branchComparison: branchComparison ?? EMPTY_BRANCH_COMPARISON,
            branchComparisonError,
          }),
          "last-turn": createEmptyGitDataset("last-turn", true),
        };
        const nextState: GitPaneRepositoryState = {
          workspaceKey,
          summary,
          identity: identity ?? EMPTY_GIT_IDENTITY,
          placeholder: { enabled: false },
          loading: false,
          error: null,
          revision: ++revisionRef.current,
          sourceOptions: buildGitSourceOptions(datasets),
          datasets,
        };
        setCachedGitRepositoryState(cacheKey, nextState);
        setRepositoryState(nextState);
      },
      onError: (error: unknown) => {
        const message = getErrorMessage(error);
        logger.warn("[useGitRepository] 读取 Git 仓库状态失败", { workspacePath, error: message });
        setRepositoryState(
          createInitialGitRepositoryState(workspacePath, {
            workspaceKey,
            loading: false,
            error: message,
            revision: ++revisionRef.current,
          }),
        );
      },
    });
    schedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      if (schedulerRef.current === scheduler) schedulerRef.current = null;
      lastLiveRefreshInputRef.current = null;
    };
  }, [cacheKey, gitService, workspaceKey, workspacePath, workspaceRpcEnabled]);

  useEffect(() => {
    const next: GitLiveDataRefreshInput = {
      workspacePath,
      workspaceKey,
      includeExtendedData,
      refreshToken,
      workspaceRpcEnabled,
    };
    if (shouldRefreshLiveGitData(lastLiveRefreshInputRef.current, next)) {
      schedulerRef.current?.request(includeExtendedData);
    }
    lastLiveRefreshInputRef.current = next;
  }, [
    gitService,
    includeExtendedData,
    refreshToken,
    workspaceKey,
    workspacePath,
    workspaceRpcEnabled,
  ]);

  return useMemo(() => {
    const currentRepositoryState =
      repositoryState.workspaceKey === workspaceKey &&
      repositoryState.summary.workspacePath === workspacePath
        ? repositoryState
        : ((workspaceRpcEnabled ? getCachedGitRepositoryState(cacheKey) : undefined) ??
          createInitialGitRepositoryState(workspacePath, { workspaceKey }));
    const datasets = {
      ...currentRepositoryState.datasets,
      "last-turn": options.lastTurnDataset ?? createEmptyGitDataset("last-turn", true),
    };
    return {
      ...currentRepositoryState,
      sourceOptions: buildGitSourceOptions(datasets),
      datasets,
    };
  }, [
    cacheKey,
    options.lastTurnDataset,
    repositoryState,
    workspaceKey,
    workspacePath,
    workspaceRpcEnabled,
  ]);
}
