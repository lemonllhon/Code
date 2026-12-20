import { useCallback, useState } from "react";
import type { WorkspaceMainView } from "./types.js";
import type { AutomationsNavigationTarget } from "./useWorkspaceTaskNavigation.js";
import { useWorkspaceMainViewSettingsExit } from "./useWorkspaceMainViewSettingsExit.js";

export function useWorkspaceMainViewState(isWorkspaceVisible: boolean) {
  const [workspaceMainView, setWorkspaceMainView] = useState<WorkspaceMainView>("chat");
  const [openAutomationId, setOpenAutomationId] = useState<string | null>(null);
  const [openAutomationTab, setOpenAutomationTab] = useState<NonNullable<
    AutomationsNavigationTarget["automationTab"]
  > | null>(null);
  const [pluginStoreReturnScopeKey, setPluginStoreReturnScopeKey] = useState("user");
  const [pluginStoreOpenVersion, setPluginStoreOpenVersion] = useState(0);
  const [openTeamRoomId, setOpenTeamRoomId] = useState<string | null>(null);

  const handleNavigateToTaskMain = useCallback(() => {
    setWorkspaceMainView("chat");
  }, []);

  const { preserveNextSettingsExit } = useWorkspaceMainViewSettingsExit({
    isWorkspaceVisible,
    workspaceMainView,
    onExitSettings: handleNavigateToTaskMain,
  });

  const handleNavigateToAutomationsMain = useCallback((target: AutomationsNavigationTarget) => {
    setOpenAutomationId(target.automationId ?? null);
    setOpenAutomationTab(target.automationTab ?? null);
    setWorkspaceMainView("automations");
  }, []);

  const handleNavigateToPluginStoreMain = useCallback(() => {
    // 通用入口没有 scope 上下文，默认回到 User；Settings 显式带 scope 的入口会在
    // 导航完成后覆盖这次默认值，避免沿用上一次 Workspace scope。
    setPluginStoreReturnScopeKey("user");
    setPluginStoreOpenVersion((version) => version + 1);
    preserveNextSettingsExit();
    setWorkspaceMainView("plugin-store");
  }, [preserveNextSettingsExit]);

  const handleNavigateToTeamChatMain = useCallback((roomId?: string) => {
    setOpenTeamRoomId(roomId ?? null);
    setWorkspaceMainView("team-chat");
  }, []);

  const handleOpenAutomationConsumed = useCallback(() => {
    setOpenAutomationId(null);
    setOpenAutomationTab(null);
  }, []);

  return {
    workspaceMainView,
    setWorkspaceMainView,
    openAutomationId,
    openAutomationTab,
    pluginStoreReturnScopeKey,
    setPluginStoreReturnScopeKey,
    pluginStoreOpenVersion,
    setPluginStoreOpenVersion,
    openTeamRoomId,
    setOpenTeamRoomId,
    preserveNextSettingsExit,
    handleNavigateToTaskMain,
    handleNavigateToAutomationsMain,
    handleNavigateToPluginStoreMain,
    handleNavigateToTeamChatMain,
    handleOpenAutomationConsumed,
  };
}
