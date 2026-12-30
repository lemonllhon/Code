import { useEffect } from "react";
import type { IPlatformService, Locale } from "@lcode/shared";
import { useTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { dispatchDesktopAssistantNavigation } from "./desktopAssistantNavigation.js";

/** 绑定 Desktop Main 侧桌面助手的白名单导航事件与当前本地窗口上下文同步。 */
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
    void platform.syncDesktopAssistantContext({
      locale,
      ...(activeWorkspacePath ? { workspacePath: activeWorkspacePath } : {}),
      ...(activeWorkspaceIdentity ? { workspaceIdentity: activeWorkspaceIdentity } : {}),
    });
  }, [activeWorkspaceIdentity, activeWorkspacePath, isDesktop, locale, platform]);
}
