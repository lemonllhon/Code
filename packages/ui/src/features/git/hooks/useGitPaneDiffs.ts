import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IGitService } from "@lcode/services";
import type { GitChangeSourceId, GitDiffResult } from "@lcode/shared";
import type { GitPaneFileChange } from "./useGitRepository.js";
import { getDiffCacheKey, getErrorMessage } from "@/features/git/pane/helpers.js";
import { trimGitPaneDiffs, type DiffEntry } from "@/features/git/pane/diffMemory.js";
import { logger } from "@/shared/lib/logger.js";

const EMPTY_ENTRIES: Record<string, DiffEntry> = {};

function sameDiff(left: GitDiffResult | null | undefined, right: GitDiffResult): boolean {
  return (
    !!left &&
    left.path === right.path &&
    left.availability === right.availability &&
    left.patch === right.patch &&
    left.beforeContent === right.beforeContent &&
    left.afterContent === right.afterContent &&
    left.summary === right.summary
  );
}

export function useGitPaneDiffs({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  gitService,
  revision,
  pinned,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  gitService: IGitService;
  revision: number;
  pinned: string | null;
}) {
  const identity = workspaceIdentity?.trim() || undefined;
  const scope = useMemo(
    () => ({
      request: { workspacePath, workspaceIdentity: identity },
      workspaceRemoteSessionId,
      gitService,
      entries: EMPTY_ENTRIES,
      searchMatch: null as string | null,
      pending: new Map<string, { revision: number; promise: Promise<GitDiffResult | null> }>(),
    }),
    [workspacePath, identity, workspaceRemoteSessionId, gitService],
  );
  const latestScope = useRef<typeof scope | null>(scope);
  const currentRevision = useRef(revision);
  const pinnedRef = useRef(pinned);
  latestScope.current = scope;
  currentRevision.current = revision;
  pinnedRef.current = pinned;
  const [, setSnapshot] = useState(scope.entries);
  useEffect(() => {
    latestScope.current = scope;
    return () => {
      latestScope.current = null;
    };
  }, [scope]);
  const publish = useCallback(
    (entries: Record<string, DiffEntry>) => {
      if (latestScope.current !== scope) return;
      scope.entries = trimGitPaneDiffs(
        entries,
        pinnedRef.current,
        undefined,
        undefined,
        scope.searchMatch,
      );
      setSnapshot(scope.entries);
    },
    [scope],
  );
  useEffect(() => {
    const next = trimGitPaneDiffs(scope.entries, pinned, undefined, undefined, scope.searchMatch);
    if (next !== scope.entries) publish(next);
  }, [scope, pinned, publish]);
  const load = useCallback(
    async (
      change: GitPaneFileChange,
      sourceId: GitChangeSourceId,
    ): Promise<GitDiffResult | null> => {
      if (change.diff || sourceId === "last-turn") return change.diff ?? null;
      const key = getDiffCacheKey(sourceId, change.path);
      // revision 前进时等待同文件原有读取完成；旧 Host 消费者不能再发起读取。
      const earlier = scope.pending.get(key);
      if (earlier && earlier.revision !== revision) await earlier.promise;
      if (latestScope.current !== scope || currentRevision.current !== revision) return null;
      const inflight = scope.pending.get(key);
      if (inflight) return inflight.promise;
      const previous = scope.entries[key];
      if (previous?.revision === revision && !previous.loading) return previous.diff;
      publish({
        ...scope.entries,
        [key]: { revision, loading: true, diff: previous?.diff ?? null },
      });
      const promise = (async () => {
        let diff: GitDiffResult;
        try {
          diff = await gitService.getDiff({ ...scope.request, path: change.path, sourceId });
        } catch (error) {
          if (latestScope.current !== scope) return null;
          const message = getErrorMessage(error);
          logger.warn("[GitPane] 读取文件 diff 失败", {
            workspacePath,
            sourceId,
            path: change.path,
            error: message,
          });
          diff = {
            path: change.path,
            availability: "unavailable",
            patch: null,
            beforeContent: null,
            afterContent: null,
            summary: message,
          };
        }
        if (latestScope.current !== scope) return null;
        const updated = { ...scope.entries };
        delete updated[key];
        updated[key] = {
          revision,
          loading: false,
          diff: sameDiff(previous?.diff, diff) ? previous!.diff : diff,
        };
        publish(updated);
        return diff;
      })();
      scope.pending.set(key, { revision, promise });
      try {
        return await promise;
      } finally {
        if (scope.pending.get(key)?.promise === promise) scope.pending.delete(key);
      }
    },
    [scope, revision, gitService, workspacePath, publish],
  );
  const retainSearchMatch = useCallback(
    (key: string | null, diff?: GitDiffResult | null) => {
      if (latestScope.current !== scope || scope.searchMatch === key) return;
      scope.searchMatch = key;
      // 大文件可能在搜索完成后已被冷缓存驱逐，直接交给即将打开的预览。
      const entries =
        key && diff && !scope.entries[key]
          ? { ...scope.entries, [key]: { revision, loading: false, diff } }
          : scope.entries;
      publish(entries);
    },
    [scope, publish, revision],
  );
  return { entries: scope.entries, load, retainSearchMatch, workspaceScope: scope };
}
