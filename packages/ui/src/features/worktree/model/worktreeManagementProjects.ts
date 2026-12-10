import {
  isProjectCombinationId,
  localProjectPathKey,
  projectMemberIsInOrigin,
  projectMemberWorkspaceIdentity,
  type AppSettings,
  type ProjectDefinition,
} from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { SidebarExecutionSetEntry } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { resolveSessionConfigurationProjects } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import type { SidebarWorktreeEntry } from "@/features/sidebar/hooks/useSidebarWorktrees.js";

export function worktreeManagementScopeKey(
  scope: { workspacePath?: string | null; workspaceIdentity?: string } | null | undefined,
): string {
  const identity = scope?.workspaceIdentity?.trim();
  if (identity) return identity;
  const path = scope?.workspacePath?.trim();
  return path ? localProjectPathKey(path) : "";
}

export function filterManagementExecutionSets(
  entries: SidebarExecutionSetEntry[],
  project: WorkspaceTabState | undefined,
  hostScope: boolean,
) {
  const key = worktreeManagementScopeKey(project);
  return entries.filter(
    (entry) =>
      hostScope ||
      ((!project?.localProjectId ||
        entry.snapshot.projectContext.projectId === project.localProjectId) &&
        (worktreeManagementScopeKey(entry.origin) === key ||
          entry.snapshot.projectContext.members.some(
            (member) =>
              worktreeManagementScopeKey({
                workspacePath: member.sourcePath,
                workspaceIdentity: member.workspaceIdentity,
              }) === key,
          ))),
  );
}
export interface WorktreeManagementProject extends WorkspaceTabState {
  members: WorkspaceTabState[];
}

export function findWorktreeManagementProject(
  projects: WorktreeManagementProject[],
  target: { localProjectId?: string; workspacePath?: string | null; workspaceIdentity?: string },
) {
  const key = worktreeManagementScopeKey(target);
  if (!key) return undefined;
  const hasMember = (project: WorktreeManagementProject) =>
    project.members.some((member) => worktreeManagementScopeKey(member) === key);
  // 共用目录不能决定逻辑项目归属；显式选择必须同时匹配项目 ID 和完整执行身份。
  if (target.localProjectId) {
    return projects.find(
      (project) => project.localProjectId === target.localProjectId && hasMember(project),
    );
  }
  // 原因：目标未携带显式 localProjectId 时（如侧栏工作树行打开管理/删除），原 find 会误命中排在前面的组合项目，
  // 进而按组合 projectId 过滤掉基础项目的工作树。修复依据：排除组合项目并优先命中主目录一致的基础项目。
  const nonCombination = projects.filter(
    (project) => !isProjectCombinationId(project.localProjectId ?? ""),
  );
  return (
    nonCombination.find(
      (project) => worktreeManagementScopeKey(project) === key && hasMember(project),
    ) ??
    nonCombination.find(hasMember) ??
    projects.find(hasMember)
  );
}

/** 同一 Host 范围只能扩展到同一个已解析 attachment，不能按路径借用其它远端。 */
export function resolveWorktreeManagementScopes<TServices>(
  members: WorkspaceTabState[],
  selected: WorkspaceTabState | undefined,
  hostScope: boolean,
  lookup: ReadonlyMap<string, { services: TServices }>,
): WorkspaceTabState[] {
  if (!selected) return [];
  const key = (member: WorkspaceTabState) =>
    member.workspaceIdentity?.trim() || member.workspacePath;
  const owner = lookup.get(key(selected));
  if (!hostScope || !owner) return [selected];
  return [
    ...new Map(
      members
        .filter((member) => lookup.get(key(member))?.services === owner.services)
        .map((member) => [key(member), member]),
    ).values(),
  ];
}

/** 复用配置页的项目来源；工作树管理额外保留各成员的原目录身份。 */
export function resolveWorktreeManagementProjects(
  settings: AppSettings | null,
  tabs: WorkspaceTabState[],
  entries: SidebarWorktreeEntry[] = [],
  remote: Parameters<typeof resolveSessionConfigurationProjects>[0] = {
    settings,
    workspaceTabs: tabs,
    worktreeEntries: entries,
    sessionsById: {},
    sessionIdByWorkspaceIdentity: {},
  },
): WorktreeManagementProject[] {
  const key = (scope: { workspacePath: string; workspaceIdentity?: string }) =>
    scope.workspaceIdentity?.trim() || scope.workspacePath;
  const definitions: readonly ProjectDefinition[] =
    settings?.projectDefinitions?.projects ?? settings?.localProjects ?? [];
  const projects = resolveSessionConfigurationProjects({
    ...remote,
    settings,
    workspaceTabs: tabs,
    worktreeEntries: entries,
  }).map((project) => {
    const original = tabs.find((tab) => key(tab) === key(project));
    const root: WorkspaceTabState = {
      ...original,
      ...project,
      kind: "workspace",
      id: original?.id ?? key(project),
    };
    const definition = definitions.find((item) => item.id === project.localProjectId);
    const members = definition
      ? (definition.members ?? definition.sourceFolderPaths.map((path) => ({ path }))).map(
          (member): WorkspaceTabState => {
            const identity = projectMemberWorkspaceIdentity(member, definition.workspaceIdentity);
            const saved = tabs.find((tab) => key(tab) === (identity?.trim() || member.path));
            return {
              ...saved,
              kind: "workspace",
              id: saved?.id ?? (identity || member.path),
              workspacePath: member.path,
              workspaceIdentity: identity,
              label: member.path.replace(/\\/gu, "/").split("/").at(-1) || member.path,
              remoteSessionId:
                saved?.remoteSessionId ??
                (projectMemberIsInOrigin(member, definition.workspaceIdentity)
                  ? root.remoteSessionId
                  : undefined),
              localProjectId: definition.id,
            };
          },
        )
      : [root];
    return { ...root, members };
  });
  // 项目成员可来自列表回读；其原目录属于已保存逻辑项目，不再复制为第二个项目选项。
  const unique = new Map<string, WorktreeManagementProject>();
  for (const project of projects) {
    const id = project.localProjectId ? `project:${project.localProjectId}` : key(project);
    if (!unique.has(id)) unique.set(id, project);
  }
  return [...unique.values()].filter(
    (project) =>
      project.localProjectId ||
      !projects.some(
        (owner) =>
          owner.localProjectId && owner.members.some((member) => key(member) === key(project)),
      ),
  );
}
