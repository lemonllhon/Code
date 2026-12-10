import { useRef } from "react";
import type { LCodeWorkspaceRef } from "@lcode/shared";
import type { GitPaneDataset } from "./useGitRepository.js";
import { useActiveExecutionWorkspace } from "@/features/worktree/hooks/useActiveExecutionWorkspace.js";
import { useGitRepository } from "./useGitRepository.js";
import { useGitAutoRefresh } from "./useGitAutoRefresh.js";
import { useSessionGitLastTurn } from "./useSessionGitLastTurn.js";
import type { GitTurnReviewRequest } from "@/features/conversation/timeline/gitTurnReview.js";

/** App 与组合回归共用的读取编排；Git 版本不得使会话执行目录失效。 */
export function useWorkspaceGitState(options: {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
  reviewSessionId?: string | null;
  workspaceRemoteSessionId?: string | null;
  rpcTarget?: { remoteSessionId?: string | null; remoteTarget?: unknown };
  gitRefreshToken: number;
  historyRefreshToken?: number;
  includeExtendedData: boolean;
  livePanelVisible: boolean;
  autoRefreshEnabled: boolean;
  reviewTurn?: GitTurnReviewRequest | null;
  onAutoRefresh: () => void;
}) {
  // 修复依据：旧 App 共用 Git/目录失效版本，监听建立后的刷新反向卸载目录与详情。
  // 实际路径只由会话/Host 身份及工作树生命周期决定，仓库刷新没有更换路径的权限。
  const execution = useActiveExecutionWorkspace(
    options.workspacePath,
    options.workspaceIdentity,
    options.sessionId,
    options.workspaceRemoteSessionId,
  );
  const workspace = execution.workspace;
  const originKey = `${options.workspaceRemoteSessionId ?? "__local__"}\0${options.workspaceIdentity?.trim() || options.workspacePath}`;
  // 根因：切会话短暂 pending 期间 execution.workspace 变 undefined 会反复卸载并重建 fs.watch。
  // 修复依据：仅在同一源工作区且未报错的 pending 过渡期保活上次确认的监听目录，不向业务层透传未验证路径。
  const lastWatchWorkspaceRef = useRef<{ originKey: string; workspace: LCodeWorkspaceRef } | null>(
    null,
  );
  if (workspace) {
    lastWatchWorkspaceRef.current = { originKey, workspace };
  } else if (execution.error || lastWatchWorkspaceRef.current?.originKey !== originKey) {
    lastWatchWorkspaceRef.current = null;
  }
  const autoRefreshWorkspace =
    workspace ?? (execution.pending ? lastWatchWorkspaceRef.current?.workspace : undefined);
  const lastTurnDataset: GitPaneDataset = useSessionGitLastTurn({
    workspacePath: options.workspacePath,
    workspaceIdentity: options.workspaceIdentity,
    remoteSessionId: options.rpcTarget?.remoteSessionId ?? null,
    executionWorkspacePath: workspace?.workspacePath ?? "",
    sessionId: options.reviewSessionId ?? options.sessionId,
    enabled: options.includeExtendedData && Boolean(workspace),
    refreshToken: options.historyRefreshToken,
    reviewTurn: options.reviewTurn,
  });
  const gitState = useGitRepository({
    workspacePath: workspace?.workspacePath ?? "",
    workspaceIdentity: workspace?.workspaceIdentity,
    activeTaskId: options.sessionId,
    enabled: Boolean(workspace),
    includeExtendedData: options.includeExtendedData,
    lastTurnDataset,
    refreshToken: options.gitRefreshToken,
    remoteSessionId: options.rpcTarget?.remoteSessionId ?? null,
    remoteTarget: options.rpcTarget?.remoteTarget,
  });
  useGitAutoRefresh({
    workspacePath: autoRefreshWorkspace?.workspacePath ?? "",
    workspaceIdentity: autoRefreshWorkspace?.workspaceIdentity,
    remoteSessionId: options.rpcTarget?.remoteSessionId ?? null,
    gitSummary: gitState.summary,
    gitSummaryWorkspaceKey: gitState.workspaceKey,
    enabled: options.autoRefreshEnabled && Boolean(autoRefreshWorkspace),
    livePanelVisible: options.livePanelVisible,
    onRefreshGit: options.onAutoRefresh,
  });
  return { execution, gitState };
}
