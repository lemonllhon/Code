import { useMemo } from "react";
import { findProjectDefinition } from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSidebarExecutionSets } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";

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
        enabled &&
        (!projectLoading || Boolean(settings)) &&
        entry.snapshot.status !== "archived" &&
        (entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath) === scope &&
        query.supported.includes(scope) &&
        (entry.snapshot.origin.workspaceIdentity?.trim() || entry.snapshot.origin.workspacePath) ===
          scope &&
        entry.snapshot.projectContext.projectId === project?.id,
    )
    .map((entry) => entry.snapshot);
  const loading =
    enabled &&
    ((projectLoading && !settings) || !query.hasRead(scope) || query.loading.includes(scope));
  const ready = snapshots
    .filter((snapshot) => {
      if (
        loading ||
        query.failures[scope] ||
        snapshot.status !== "ready" ||
        snapshot.projectUpdate ||
        snapshot.deletion
      )
        return false;
      // 工作集可复用已准备的绑定；当前目录能否再建一棵树不代表这些绑定的状态。
      const members = snapshot.projectContext.members.filter(
        (member) => !snapshot.activeMemberIds || snapshot.activeMemberIds.includes(member.memberId),
      );
      return (
        members.length > 0 &&
        snapshot.repositories.every(
          (repository) => repository.status === "ready" && repository.bindingId,
        ) &&
        members.every((member) =>
          snapshot.repositories.some(
            (repository) =>
              repository.memberIds.includes(member.memberId) &&
              (!member.repositoryId || repository.id === member.repositoryId),
          ),
        )
      );
    })
    .sort(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id),
    );
  return {
    snapshots,
    ready,
    loading,
    error: enabled ? query.failures[scope] : undefined,
    capabilityError: enabled ? query.capabilityFailures[scope] : undefined,
    refresh: () => query.refresh(scope),
  };
}
