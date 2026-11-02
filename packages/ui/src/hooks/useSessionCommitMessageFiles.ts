import { useEffect, useState } from "react";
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
  } = options;
  const { gitService, lcodeAgentService } = useServices();
  const { rowsRange, fileChanges } = useV4Conversation();
  const [result, setResult] = useState<{ scopeKey: string; paths: string[] } | null>(null);
  useEffect(() => {
    if (!enabled || !sessionId) {
      setResult(null);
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
          remoteSessionId: remoteSessionId ?? undefined,
        });
        if (!directory.fileScopeSessionIds?.includes(sessionId)) {
          throw new Error("Host does not provide authoritative session file scope");
        }
        const paths = await collectSessionCommitFilePaths(
          { rowsRange, fileChanges },
          directory.fileScopeSessionIds,
          () => alive,
        );
        for (const path of paths) candidates.add(path);
      }
      if (!alive) return;
      const current = await gitService.refresh({ workspacePath, workspaceIdentity });
      if (!alive) return;
      const paths =
        candidates.size && current.summary.isGitAvailable && current.summary.isRepository
          ? filterGitFilesByCurrentSession({
              files: [...current.stagedChanges, ...current.unstagedChanges],
              currentSessionFilePaths: [...candidates],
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
    workspacePath,
    workspaceIdentity,
    remoteSessionId,
    candidatePathsKey,
    originWorkspacePath,
    originWorkspaceIdentity,
    refreshKey,
    rowsRange,
    fileChanges,
    gitService,
    lcodeAgentService,
  ]);
  return enabled && result?.scopeKey === scopeKey ? result.paths : [];
}
