import { useEffect } from "react";
import type { IPlatformService, Locale } from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { resolveWorkspaceStateKey } from "@/features/conversation/store/lcodeSessionStoreSelectors.js";
import { dispatchDesktopAssistantNavigation } from "./desktopAssistantNavigation.js";
import { readLCodeThemeSnapshot } from "./readLCodeThemeTokens.js";

/** 绑定 Desktop Main 侧桌面助手的白名单导航事件与当前本地窗口上下文（含活跃会话）同步。 */
export function useDesktopAssistantRootBridge(params: {
  platform: IPlatformService;
  locale: Locale;
  isDesktop?: boolean;
  activeWorkspacePath?: string | null;
  activeWorkspaceIdentity?: string | null;
  activateTabByPath: (workspacePath: string, options?: { workspaceIdentity?: string }) => boolean;
}) {
  const {
    platform,
    locale,
    isDesktop,
    activeWorkspacePath,
    activeWorkspaceIdentity,
    activateTabByPath,
  } = params;
  const openSettingsTab = useTabStore((state) => state.openSettingsTab);
  const activeTaskId = useLCodeSessionStore((state) => {
    if (!activeWorkspacePath) return null;
    const key = resolveWorkspaceStateKey(activeWorkspacePath, activeWorkspaceIdentity ?? undefined);
    return state.workspaces[key]?.activeTaskId ?? null;
  });
  const activeTaskTitle = useLCodeSessionStore((state) => {
    if (!activeWorkspacePath || !activeTaskId) return null;
    const key = resolveWorkspaceStateKey(activeWorkspacePath, activeWorkspaceIdentity ?? undefined);
    const ws = state.workspaces[key];
    return (
      ws?.taskListCache?.find((t) => t.taskId === activeTaskId)?.title ??
      ws?.optimisticTaskListByTaskId?.[activeTaskId]?.title ??
      null
    );
  });

  useEffect(() => {
    if (!platform.onDesktopAssistantNavigate) return;
    return platform.onDesktopAssistantNavigate((event) => {
      dispatchDesktopAssistantNavigation(event, {
        openSettingsTab,
        focusSession: (workspacePath, sessionId) => {
          if (workspacePath) activateTabByPath(workspacePath);
          if (workspacePath && sessionId) {
            useLCodeSessionStore.getState().setActiveTaskId(workspacePath, sessionId);
          }
        },
      });
    });
  }, [activateTabByPath, openSettingsTab, platform]);

  useEffect(() => {
    if (!isDesktop || !platform.syncDesktopAssistantContext) return;
    const pushContext = () => {
      const themeSnapshot = readLCodeThemeSnapshot();
      void platform.syncDesktopAssistantContext?.({
        locale,
        ...themeSnapshot,
        ...(activeWorkspacePath ? { workspacePath: activeWorkspacePath } : {}),
        ...(activeWorkspaceIdentity ? { workspaceIdentity: activeWorkspaceIdentity } : {}),
        ...(activeTaskId ? { sessionId: activeTaskId } : {}),
        ...(activeTaskTitle ? { sessionDisplayName: activeTaskTitle } : {}),
      });
    };
    pushContext();
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") {
      return;
    }
    // 监听 LCode 主题切换（class / style / data-theme），实时同步给独立 Rust 悬浮小窗。
    let rafId = 0;
    const observer = new MutationObserver(() => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        pushContext();
      });
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [
    activeTaskId,
    activeTaskTitle,
    activeWorkspaceIdentity,
    activeWorkspacePath,
    isDesktop,
    locale,
    platform,
  ]);
}
