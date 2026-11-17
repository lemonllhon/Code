import { useMemo } from "react";
import { findProjectDefinition } from "@lcode/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useServices } from "./useServices.js";
import { useSettings } from "./useSettingService.js";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";
import { useSidebarExecutionSets } from "./useSidebarExecutionSets.js";

/** 复用原列表投影和订阅；草稿只选择 ID，Host 继续拥有工作集事实。 */
export function useDraftExecutionSets(workspacePath: string, workspaceIdentity?: string) {
  const services = useServices();
  const { settings, loading: projectLoading } = useSettings(useBaseWorkspaceServices());
  const project = findProjectDefinition(
    settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
    workspacePath,
    workspaceIdentity,
  );
  const scope = workspaceIdentity?.trim() || workspacePath;
  const projects = useMemo<WorkspaceTabState[]>(
    () => [{ id: scope, kind: "workspace", label: scope, workspacePath, workspaceIdentity }],
    [scope, workspacePath, workspaceIdentity],
  );
  const lookup = useMemo(
    () => new Map([[scope, { services, isRemoteWorkspace: Boolean(workspaceIdentity) }]]),
    [scope, services, workspaceIdentity],
  );
  const query = useSidebarExecutionSets(projects, lookup);
  // 中文依据：同路径可出现在多个逻辑项目；核对当前项目与身份，已归档计划仅在管理页保留。
  const snapshots = query.entries
    .filter(
      (entry) =>
        !projectLoading &&
        entry.snapshot.status !== "archived" &&
        (entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath) === scope &&
        query.supported.includes(scope) &&
        (entry.snapshot.origin.workspaceIdentity?.trim() || entry.snapshot.origin.workspacePath) ===
          scope &&
        (!project || entry.snapshot.projectContext.projectId === project.id),
    )
    .map((entry) => entry.snapshot);
  const ready = snapshots.filter(
    (snapshot) => !query.failures[scope] && snapshot.status === "ready" && !snapshot.projectUpdate,
  );
  return {
    snapshots,
    ready,
    loading: projectLoading || query.loading.includes(scope),
    error: query.failures[scope],
    refresh: () => query.refresh(scope),
  };
}
