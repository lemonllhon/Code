import { useMemo } from "react";
import { findProjectDefinition } from "@lcode/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useServices } from "./useServices.js";
import { useSettings } from "./useSettingService.js";
import { useBaseWorkspaceServices } from "./useWorkspaceServices.js";
import { useSidebarExecutionSets } from "./useSidebarExecutionSets.js";

/** 复用原列表投影和订阅；草稿只选择 ID，Host 继续拥有工作集事实。 */
export function useDraftExecutionSets(
  workspacePath: string,
  workspaceIdentity?: string,
  enabled = true,
  projectId?: string,
) {
  const services = useServices();
  const { settings, loading: projectLoading } = useSettings(useBaseWorkspaceServices());
  const project = findProjectDefinition(
    settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
    workspacePath,
    workspaceIdentity,
    projectId,
  );
  const scope = workspaceIdentity?.trim() || workspacePath;
  const projects = useMemo<WorkspaceTabState[]>(
    () =>
      enabled
        ? [{ id: scope, kind: "workspace", label: scope, workspacePath, workspaceIdentity }]
        : [],
    [enabled, scope, workspacePath, workspaceIdentity],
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
        (!(projectId ?? project?.id) ||
          entry.snapshot.projectContext.projectId === (projectId ?? project?.id)),
    )
    .map((entry) => entry.snapshot);
  const loading =
    enabled && (projectLoading || !query.hasRead(scope) || query.loading.includes(scope));
  const ready = snapshots
    .filter(
      (snapshot) =>
        !loading &&
        !query.failures[scope] &&
        snapshot.status === "ready" &&
        !snapshot.projectUpdate,
    )
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id),
    );
  return {
    snapshots,
    ready,
    loading,
    error: query.failures[scope],
    capabilityError: query.capabilityFailures[scope],
    refresh: () => query.refresh(scope),
  };
}
