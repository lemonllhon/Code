import { useEffect, useRef, useState } from "react";
import { useServices } from "./useServices.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";
import { collectSessionCommitFilePaths } from "@/git-action-menu/sessionCommitMessageFiles.js";
import { filterGitFilesByCurrentSession } from "@/git-action-menu/currentSessionFileScope.js";
import { logger } from "@/logger.js";

export function useSessionCommitMessageFiles(options: {
  enabled: boolean;
  scopeKey: string;
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  originWorkspacePath?: string;
  originWorkspaceIdentity?: string;
  remoteSessionId?: string | null;
  candidatePathsKey: string;
  refreshKey: string;
  /** 仅反映工作区 Git 脏状态变化的键，与会话历史扫描解耦，避免每次文件编辑重扫整棵历史树。 */
  gitRefreshKey?: string;
}): string[] {
  const {
    enabled,
    scopeKey,
    sessionId,
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    originWorkspacePath,
    originWorkspaceIdentity,
    candidatePathsKey,
    refreshKey,
    gitRefreshKey = "",
  } = options;
  const { gitService, lcodeAgentService } = useServices();
  const { rowsRange, fileChanges } = useV4Conversation();
  const turnFilePathsCacheRef = useRef<Map<string, readonly string[]>>(new Map());
  const [historyCandidates, setHistoryCandidates] = useState<{
    scopeKey: string;
    paths: string[];
  } | null>(null);
  const [result, setResult] = useState<{ scopeKey: string; paths: string[] } | null>(null);

  // 根因：原先把 gitDirtyFileCount / gitWorktreeChangeSummary 混进同一 effect 依赖，
  // 工作区每编辑一个文件都会重调 listSessionSubagents + 全量 rowsRange + 全历史 fileChanges（日均 12,263 次）。
  // 修复依据：将“会话历史修改路径收集”与“按当前 Git 脏状态过滤”拆成两段独立 effect，
  // 历史段仅响应会话历史水位并复用终态 turn 路径缓存，同时通过 fileScopeOnly=true 跳过 CLI 全量消息反序列化。
  useEffect(() => {
    if (!enabled || !sessionId) {
      setHistoryCandidates(null);
      return;
    }
    let alive = true;
    void (async () => {
      const candidates = new Set<string>(JSON.parse(candidatePathsKey) as string[]);
      if (rowsRange) {
        // actor ID 可能仅预分配而未持久化；文件谱系只认 Host 的父子关系，不能合并 UI 历史 ID。
        const directory = await lcodeAgentService.listSessionSubagents({
          workspacePath: originWorkspacePath ?? workspacePath,
          workspaceIdentity: originWorkspaceIdentity ?? workspaceIdentity,
          sessionId,
          includeFileScope: true,
          fileScopeOnly: true,
          remoteSessionId: remoteSessionId ?? undefined,
        });
        if (!directory.fileScopeSessionIds?.includes(sessionId)) {
          throw new Error("Host does not provide authoritative session file scope");
        }
        const paths = await collectSessionCommitFilePaths(
          { rowsRange, fileChanges },
          directory.fileScopeSessionIds,
          () => alive,
          turnFilePathsCacheRef.current,
        );
        for (const path of paths) candidates.add(path);
      }
      if (!alive) return;
      setHistoryCandidates({ scopeKey, paths: [...candidates].sort() });
    })().catch((error: unknown) => {
      if (!alive) return;
      setHistoryCandidates({ scopeKey, paths: [] });
      logger.lifecycle.warn("[v4-pane] 手动提交纪要文件范围读取失败", {
        sessionId,
        error: String(error),
      });
    });
    return () => {
      alive = false;
    };
  }, [
    enabled,
    scopeKey,
    sessionId,
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    candidatePathsKey,
    originWorkspacePath,
    originWorkspaceIdentity,
    refreshKey,
    rowsRange,
    fileChanges,
    lcodeAgentService,
  ]);

  const activeCandidates =
    enabled && historyCandidates?.scopeKey === scopeKey ? historyCandidates.paths : null;

  useEffect(() => {
    if (!enabled || !sessionId || activeCandidates === null) {
      setResult(null);
      return;
    }
    if (activeCandidates.length === 0) {
      setResult({ scopeKey, paths: [] });
      return;
    }
    let alive = true;
    void (async () => {
      const current = await gitService.refresh({ workspacePath, workspaceIdentity });
      if (!alive) return;
      const paths =
        current.summary.isGitAvailable && current.summary.isRepository
          ? filterGitFilesByCurrentSession({
              files: [...current.stagedChanges, ...current.unstagedChanges],
              currentSessionFilePaths: activeCandidates,
              gitSummary: current.summary,
              workspacePath,
            }).map((file) => file.path)
          : [];
      setResult({ scopeKey, paths: [...new Set(paths)] });
    })().catch((error: unknown) => {
      if (!alive) return;
      setResult({ scopeKey, paths: [] });
      logger.lifecycle.warn("[v4-pane] 手动提交纪要文件范围读取失败", {
        sessionId,
        error: String(error),
      });
    });
    return () => {
      alive = false;
    };
  }, [
    enabled,
    scopeKey,
    sessionId,
    activeCandidates,
    gitRefreshKey,
    workspacePath,
    workspaceIdentity,
    gitService,
  ]);

  return enabled && result?.scopeKey === scopeKey ? result.paths : [];
}
