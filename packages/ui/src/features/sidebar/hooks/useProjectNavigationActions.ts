import { useCallback } from "react";
import {
  buildRemoteWorkspaceIdentity,
  findProjectDefinition,
  projectDefinitionKey,
} from "@lcode/shared";
import { submitProjectNavigation } from "./projectNavigationCommands.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useOptionalTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { reclaimWorkspaceAfterNavigationHideOrArchive } from "@/features/app-shell/model/workspaceRuntimeRelease.js";
import type { WorkspaceProjectMenuTab } from "@/features/sidebar/workspaceProjectMenu.js";

/** 所有导航动作共用设置 owner；本机项目隐藏或归档且无同目录活动项目时同步收起标签并触发空闲 Agent 回收。 */
export function useProjectNavigationActions() {
  const services = useBaseWorkspaceServices();
  const { mutateProject } = useSettings(services);
  const tabs = useOptionalTabStoreApi();
  return useCallback(
    async (
      target: WorkspaceProjectMenuTab,
      action: "archive" | "restore" | "hide" | "show",
      requireRegisteredTarget?: boolean,
    ) => {
      await submitProjectNavigation(
        { get: services.settingService.get, mutateProject },
        target,
        action,
        requireRegisteredTarget,
      );
      if (action !== "hide" && action !== "archive") return;

      const workspaceIdentity =
        target.workspaceIdentity?.trim() ||
        (target.remoteTarget
          ? buildRemoteWorkspaceIdentity(target.workspacePath, target.remoteTarget)
          : undefined);
      const settings = await services.settingService.get();
      const projects = settings.projectDefinitions?.projects ?? settings.localProjects;
      const updated = findProjectDefinition(
        projects,
        target.workspacePath,
        workspaceIdentity,
        target.localProjectId,
      );
      const sourceKey = projectDefinitionKey({
        primaryFolderPath: target.workspacePath,
        workspaceIdentity,
      });
      const hasActiveSiblingOnSameSource = projects.some(
        (other) =>
          other.id !== updated?.id &&
          !other.archivedAt &&
          !other.sidebarHiddenAt &&
          projectDefinitionKey(other) === sourceKey,
      );
      reclaimWorkspaceAfterNavigationHideOrArchive({
        scope: {
          workspacePath: target.workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
        },
        projectId: updated?.id ?? target.localProjectId,
        hasActiveSiblingOnSameSource,
        tabs,
        lcodeAgentService: services.lcodeAgentService,
      });
    },
    [services.settingService, services.lcodeAgentService, mutateProject, tabs],
  );
}
