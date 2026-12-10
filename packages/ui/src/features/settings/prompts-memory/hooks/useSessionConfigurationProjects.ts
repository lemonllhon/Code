import { useMemo } from "react";
import {
  buildRemoteWorkspaceIdentity,
  findProjectDefinition,
  isProjectCombinationId,
  type AppSettings,
  type ProjectDefinition,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import {
  useRemoteWorkspaceSessionStore,
  type RemoteWorkspaceSession,
} from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { getRemoteWorkspaceSessionEntries } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { isWorktreeSidebarWorkspace } from "@/features/worktree/model/worktreeSidebar.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import {
  useSidebarWorktrees,
  type SidebarWorktreeEntry,
} from "@/features/sidebar/hooks/useSidebarWorktrees.js";

export type SessionConfigurationProject = Pick<
  WorkspaceTabState,
  | "workspacePath"
  | "workspaceIdentity"
  | "remoteSessionId"
  | "remoteTarget"
  | "label"
  | "localProjectId"
> & { definition?: ProjectDefinition };

export const sessionConfigurationProjectKey = (project: SessionConfigurationProject) =>
  JSON.stringify([
    project.workspaceIdentity?.trim() || project.workspacePath,
    ...(isProjectCombinationId(project.localProjectId) ? [project.localProjectId] : []),
  ]);

/** 只派生配置 scope；连接和设置的所有权仍属于原注册表与服务。 */
export function resolveSessionConfigurationProjects({
  settings,
  workspaceTabs,
  worktreeEntries,
  sessionsById,
  sessionIdByWorkspaceIdentity,
  includeArchived = false,
  includeRuntimeOnly = true,
}: {
  settings: AppSettings | null;
  workspaceTabs: WorkspaceTabState[];
  worktreeEntries: SidebarWorktreeEntry[];
  sessionsById: Record<string, RemoteWorkspaceSession>;
  sessionIdByWorkspaceIdentity: Record<string, string>;
  includeArchived?: boolean;
  includeRuntimeOnly?: boolean;
}): SessionConfigurationProject[] {
  const bindings = worktreeEntries.map((entry) => entry.binding);
  const projects = new Map<string, SessionConfigurationProject>();
  const add = (project: SessionConfigurationProject, existingOnly = false) => {
    const workspaceIdentity =
      project.workspaceIdentity?.trim() ||
      (project.remoteTarget
        ? buildRemoteWorkspaceIdentity(project.workspacePath, project.remoteTarget)
        : undefined);
    const normalized = { ...project, workspaceIdentity };
    if (isWorktreeSidebarWorkspace(normalized, bindings)) return;
    const key = sessionConfigurationProjectKey(normalized);
    // 管理列表以登记和历史为准。临时连接不能重新添回刚删除的项目。
    if (existingOnly && !projects.has(key)) return;
    // 原因：tab 未携带 target 时曾覆盖保存的远端元数据；保留来源元数据，实时路由最后按 identity 绑定。
    projects.set(key, {
      ...projects.get(key),
      ...normalized,
      remoteTarget: normalized.remoteTarget ?? projects.get(key)?.remoteTarget,
    });
  };
  for (const path of settings?.recentProjects ?? [])
    add({ workspacePath: path, label: getPathLeaf(path) || path });
  for (const project of (settings?.projectDefinitions?.projects ??
    settings?.localProjects ??
    []) as ProjectDefinition[])
    add({
      workspacePath: project.primaryFolderPath,
      workspaceIdentity: project.workspaceIdentity,
      label: project.name,
      localProjectId: project.id,
    });
  // 原因：配置原先只遍历打开的 tab，保存但未打开的 SSH/WSL/Docker 项目无法选择。
  // 历史只提供身份和展示数据，不能据此连接或把远端模型替换为本地模型。
  for (const entry of getRemoteWorkspaceSessionEntries(settings ?? {}))
    add({
      workspacePath: entry.workspacePath,
      workspaceIdentity: entry.workspaceIdentity,
      remoteTarget: entry.target,
      label: getPathLeaf(entry.workspacePath) || entry.workspacePath,
    });
  for (const session of Object.values(sessionsById)) {
    const { workspacePath, workspaceIdentity } = session;
    if (!workspacePath || !workspaceIdentity?.trim()) continue;
    add(
      {
        workspacePath,
        workspaceIdentity,
        remoteTarget: session.target,
        remoteSessionId: session.sessionId,
        label: getPathLeaf(workspacePath) || workspacePath,
      },
      !includeRuntimeOnly,
    );
  }
  for (const tab of workspaceTabs) {
    if (tab.workspacePurpose === "conversation") continue;
    const local =
      !tab.workspaceIdentity && !tab.remoteTarget && !tab.remoteSessionId
        ? findProjectDefinition(
            settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
            tab.workspacePath,
            undefined,
            tab.localProjectId,
          )
        : undefined;
    add({ ...tab, label: local?.name || tab.label });
  }
  for (const { origin } of worktreeEntries) add(origin);
  return [...projects.values()].flatMap((project) => {
    const sessionId = project.workspaceIdentity
      ? sessionIdByWorkspaceIdentity[project.workspaceIdentity]
      : undefined;
    const definition = findProjectDefinition(
      settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [],
      project.workspacePath,
      project.workspaceIdentity,
      isProjectCombinationId(project.localProjectId) ? project.localProjectId : undefined,
    );
    const normalized = definition
      ? { ...project, label: definition.name, localProjectId: definition.id, definition }
      : project;
    if (definition?.archivedAt && !includeArchived) return [];
    return [
      sessionId && sessionsById[sessionId]
        ? { ...normalized, remoteSessionId: sessionId }
        : normalized,
    ];
  });
}

export function useSessionConfigurationProjects(workspaceTabs: WorkspaceTabState[]) {
  const { settings } = useSettings();
  const trees = useSidebarWorktrees(workspaceTabs);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  return useMemo(
    () =>
      resolveSessionConfigurationProjects({
        settings,
        workspaceTabs,
        worktreeEntries: trees.entries,
        sessionsById,
        sessionIdByWorkspaceIdentity,
      }),
    [settings, workspaceTabs, trees.entries, sessionsById, sessionIdByWorkspaceIdentity],
  );
}
