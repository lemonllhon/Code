import { useEffect, useState } from "react";
import { useServices } from "@/shared/hooks/useServices.js";
import { useV4Conversation } from "@/features/conversation/timeline/V4ConversationContext.js";
import {
  buildSessionCommitFileScopeCacheKey,
  collectSessionCommitFilePaths,
  readCachedSessionCommitFileScope,
  writeCachedSessionCommitFileScope,
} from "@/features/git/action-menu/sessionCommitMessageFiles.js";
import { filterGitFilesByCurrentSession } from "@/features/git/action-menu/currentSessionFileScope.js";
import { logger } from "@/shared/lib/logger.js";

// 跨组件挂载共享的有界 LRU 缓存：切换回同一未变更长会话（同 logEpoch 与 fileChangesRevision）时
// 直接命中，避免每次切会话重复串行发 60+ 页 conversationRowsRangeV4 扫描整段历史。
const sharedSessionHistoryPathsCache = new Map<string, readonly string[]>();
const sharedTerminalTurnFilePathsCache = new Map<string, readonly string[]>();
// 同 cacheKey 的单飞去重表：快速切走再切回同一未变更会话时复用同一在途 RPC，
// 且完成后无论原组件是否已卸载都先回填 LRU 缓存，避免重复触发 800ms+ 后端扫描。
const inFlightSessionHistoryPaths = new Map<
  string,
  { promise: Promise<readonly string[] | null>; subscribers: number }
>();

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
  const [historyCandidates, setHistoryCandidates] = useState<{
    scopeKey: string;
    paths: string[];
  } | null>(null);
  const [result, setResult] = useState<{ scopeKey: string; paths: string[] } | null>(null);

  // 根因：原先把 gitDirtyFileCount / gitWorktreeChangeSummary 混进同一 effect 依赖，
  // 且终态 turn 缓存挂在组件局部 useRef，切换回长会话时仍会重新全量翻页扫描 rowsRange。
  // 修复依据：历史段仅响应权威会话水位，并按 (scopeKey, sessionId, originWorkspace, remoteSessionId,
  // refreshKey, candidatePathsKey) 命中跨切换有界 LRU；未命中时再复用共享终态 turn 缓存扫描。
  useEffect(() => {
    if (!enabled || !sessionId) {
      setHistoryCandidates(null);
      return;
    }
    const originWorkspaceKey =
      originWorkspaceIdentity?.trim() ||
      originWorkspacePath ||
      workspaceIdentity?.trim() ||
      workspacePath;
    const cacheKey = buildSessionCommitFileScopeCacheKey({
      scopeKey,
      sessionId,
      originWorkspaceKey,
      remoteSessionId,
      refreshKey,
      candidatePathsKey,
    });
    const cachedHistoryPaths = readCachedSessionCommitFileScope(
      sharedSessionHistoryPathsCache,
      cacheKey,
    );
    if (cachedHistoryPaths) {
      setHistoryCandidates({ scopeKey, paths: [...cachedHistoryPaths] });
      return;
    }
    let alive = true;
    let inFlight = inFlightSessionHistoryPaths.get(cacheKey);
    if (inFlight) {
      inFlight.subscribers += 1;
    } else {
      const entry: { promise: Promise<readonly string[] | null>; subscribers: number } = {
        promise: Promise.resolve(null),
        subscribers: 1,
      };
      entry.promise = (async (): Promise<readonly string[] | null> => {
        const candidates = new Set<string>(JSON.parse(candidatePathsKey) as string[]);
        if (rowsRange) {
          // actor ID 可能仅预分配而未持久化；文件谱系只认 Host 的父子关系，不能合并 UI 历史 ID。
          // 优先经单次 session/subagents(fileScopeOnly, includeFilePaths) 直接拿回 CLI 权威路径，
          // 消除打开长会话后串行翻页 60+ rowsRange 与 120+ fileChanges 的 RPC 风暴；
          // 旧远端 CLI 未返回 fileScopePaths 时平滑回退到现有 collectSessionCommitFilePaths。
          const directory = await lcodeAgentService.listSessionSubagents({
            workspacePath: originWorkspacePath ?? workspacePath,
            workspaceIdentity: originWorkspaceIdentity ?? workspaceIdentity,
            sessionId,
            includeFileScope: true,
            fileScopeOnly: true,
            includeFilePaths: true,
            remoteSessionId: remoteSessionId ?? undefined,
          });
          if (!directory.fileScopeSessionIds?.includes(sessionId)) {
            throw new Error("Host does not provide authoritative session file scope");
          }
          if (directory.fileScopePaths !== undefined) {
            for (const path of directory.fileScopePaths) candidates.add(path);
          } else {
            if (entry.subscribers <= 0) return null;
            const paths = await collectSessionCommitFilePaths(
              { rowsRange, fileChanges },
              directory.fileScopeSessionIds,
              () => entry.subscribers > 0,
              sharedTerminalTurnFilePathsCache,
            );
            if (entry.subscribers <= 0) return null;
            for (const path of paths) candidates.add(path);
          }
        }
        const sortedPaths = [...candidates].sort();
        writeCachedSessionCommitFileScope(sharedSessionHistoryPathsCache, cacheKey, sortedPaths);
        return sortedPaths;
      })().finally(() => {
        if (inFlightSessionHistoryPaths.get(cacheKey) === entry) {
          inFlightSessionHistoryPaths.delete(cacheKey);
        }
      });
      inFlight = entry;
      inFlightSessionHistoryPaths.set(cacheKey, entry);
    }
    const activeEntry = inFlight;
    void activeEntry.promise
      .then((sortedPaths) => {
        if (!alive || !sortedPaths) return;
        setHistoryCandidates({ scopeKey, paths: [...sortedPaths] });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setHistoryCandidates({ scopeKey, paths: [] });
        logger.lifecycle.warn("[v4-pane] 手动提交纪要文件范围读取失败", {
          sessionId,
          error: String(error),
        });
      });
    return () => {
      alive = false;
      activeEntry.subscribers = Math.max(0, activeEntry.subscribers - 1);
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
