import { useEffect, useMemo, useRef } from "react";
import type { IBroadcastService, IFileWatcherService } from "@lcode/services";
import type { SkillWatchTarget } from "@lcode/shared";
import { logger } from "@/shared/lib/logger.js";
import {
  broadcastSkillsChanged,
  subscribeSkillsInvalidated,
} from "@/features/settings/plugins-mcp/model/skillsInvalidation.js";

const SKILL_WATCH_DEBOUNCE_MS = 200;

/**
 * 监听目标 Host 技能根（或尚未建目录时的最近已存在父目录）、跨窗口广播与窗口重聚焦，
 * 让外部编辑器、终端或会话内 `$skill-creator` 新建/修改/删除 `SKILL.md` 后设置页与对话面板自动热更新。
 */
export function useSkillsAutoRefresh(params: {
  enabled: boolean;
  targetKey: string;
  workspaceIdentity?: string | null;
  watchPaths: readonly SkillWatchTarget[];
  fileWatcherService?: Pick<IFileWatcherService, "watch" | "unwatch" | "onDynamicChange">;
  broadcastService?: Pick<IBroadcastService, "send" | "onMessage">;
  originId: string;
  onRefresh: () => Promise<void> | void;
}): void {
  const {
    enabled,
    targetKey,
    workspaceIdentity,
    watchPaths,
    fileWatcherService,
    broadcastService,
    originId,
    onRefresh,
  } = params;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const broadcastServiceRef = useRef(broadcastService);
  broadcastServiceRef.current = broadcastService;
  const workspaceIdentityRef = useRef(workspaceIdentity);
  workspaceIdentityRef.current = workspaceIdentity;
  const previousWatchTargetRef = useRef<{ targetKey: string; signature: string } | null>(null);

  const watchSignature = useMemo(
    () =>
      watchPaths
        .map((entry) => `${entry.recursive ? "R" : "N"}:${entry.path}`)
        .sort()
        .join("\u0000"),
    [watchPaths],
  );
  const stableWatchPaths = useMemo(() => [...watchPaths], [watchSignature]);

  useEffect(() => {
    if (!enabled || !targetKey) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void onRefreshRef.current();
      }, SKILL_WATCH_DEBOUNCE_MS);
    };

    const unsubscribeInvalidation = subscribeSkillsInvalidated({
      broadcastService,
      workspaceIdentity,
      ignoreOriginId: originId,
      onInvalidated: scheduleRefresh,
    });

    const handleVisibleOrFocus = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        scheduleRefresh();
      }
    };
    window.addEventListener("focus", handleVisibleOrFocus);
    document.addEventListener("visibilitychange", handleVisibleOrFocus);

    return () => {
      if (timer) clearTimeout(timer);
      unsubscribeInvalidation();
      window.removeEventListener("focus", handleVisibleOrFocus);
      document.removeEventListener("visibilitychange", handleVisibleOrFocus);
    };
  }, [broadcastService, enabled, originId, targetKey, workspaceIdentity]);

  useEffect(() => {
    if (!enabled || !targetKey || !fileWatcherService?.watch || stableWatchPaths.length === 0) {
      return;
    }

    const previous = previousWatchTargetRef.current;
    const upgradedSameTarget = Boolean(
      previous &&
      previous.targetKey === targetKey &&
      previous.signature !== "" &&
      previous.signature !== watchSignature,
    );
    previousWatchTargetRef.current = { targetKey, signature: watchSignature };

    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const registrations: Array<{ dispose: () => void; unwatch: () => Promise<void> }> = [];

    const triggerWatchedFileRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (cancelled) return;
        // 磁盘变更同步通知同窗口与跨窗口的 `/`、`$` 引用目录热刷新，自身由 ignoreOriginId 去重。
        broadcastSkillsChanged(broadcastServiceRef.current, workspaceIdentityRef.current, originId);
        void onRefreshRef.current();
      }, SKILL_WATCH_DEBOUNCE_MS);
    };

    void Promise.all(
      stableWatchPaths.map(async (target) => {
        try {
          const { id } = await fileWatcherService.watch({
            path: target.path,
            recursive: target.recursive,
          });
          if (cancelled) {
            void fileWatcherService.unwatch({ id }).catch(() => {});
            return;
          }
          const subscription = fileWatcherService.onDynamicChange(id)(() => {
            triggerWatchedFileRefresh();
          });
          registrations.push({
            dispose: () => subscription.dispose(),
            unwatch: () => fileWatcherService.unwatch({ id }),
          });
        } catch (error) {
          if (!cancelled) {
            logger.debug("[skills] 技能目录监听未就绪，保留聚焦与操作刷新降级", {
              path: target.path,
              recursive: target.recursive,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }),
    ).then(() => {
      // 首次从父目录升级到新建的 `.lcode/skills` 目录时，补验一次防止建目录与写 SKILL.md 落入挂接竞态窗口。
      if (!cancelled && upgradedSameTarget) {
        triggerWatchedFileRefresh();
      }
    });

    return () => {
      cancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      for (const registration of registrations) {
        registration.dispose();
        void registration.unwatch().catch(() => {});
      }
    };
  }, [enabled, fileWatcherService, originId, stableWatchPaths, targetKey, watchSignature]);
}
