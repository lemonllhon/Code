import { WorktreeSettingsProject } from "./WorktreeSettingsProject.js";
import { useMemo, useState } from "react";
import type { CreateTaskRequest } from "@/features/app-shell/layout/types.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useSidebarWorktrees } from "@/features/sidebar/hooks/useSidebarWorktrees.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { isProjectCombinationId } from "@lcode/shared";
import {
  resolveWorktreeManagementProjects,
  resolveWorktreeManagementScopes,
  findWorktreeManagementProject,
  worktreeManagementScopeKey,
} from "@/features/worktree/model/worktreeManagementProjects.js";
import { buildWorkspaceServiceLookup } from "@/features/app-shell/model/workspaceServiceResolver.js";
import { WorktreeSettingsContext } from "./WorktreeSettingsContext.js";
import { useSidebarExecutionSets } from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { useWorktreeSettingsNavigation } from "@/features/worktree/store/worktreeSidebarStore.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";

export function WorktreeSettingsSection({
  section,
  workspaceTabs,
  activeWorkspacePath,
  activeWorkspaceIdentity,
  isDesktop,
  onCreateTask,
  onBack,
  onSectionChange,
}: {
  section: "worktrees" | "environments";
  workspaceTabs: WorkspaceTabState[];
  activeWorkspacePath?: string | null;
  activeWorkspaceIdentity?: string;
  isDesktop?: boolean;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onBack?: () => void;
  onSectionChange: (section: "worktrees" | "environments") => void;
}) {
  const { intl } = useLCodeIntl();
  const [hostScope, setHostScope] = useState(false);
  const [view, setView] = useState<"general" | "worktrees" | "executionSets">("worktrees");
  const base = useBaseWorkspaceServices();
  const { settings, error: settingsError } = useSettings(base);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
  );
  const sessionIdByWorkspacePath = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspacePath,
  );
  const target = useWorktreeSettingsNavigation((state) => state.target);
  const select = useWorktreeSettingsNavigation((state) => state.select);
  const sources = useMemo(
    () =>
      resolveWorktreeManagementProjects(settings, workspaceTabs, [], {
        settings,
        workspaceTabs,
        worktreeEntries: [],
        sessionsById,
        sessionIdByWorkspaceIdentity,
      }),
    [settings, workspaceTabs, sessionsById, sessionIdByWorkspaceIdentity],
  );
  const requestedKey = worktreeManagementScopeKey(
    target ?? { workspacePath: activeWorkspacePath, workspaceIdentity: activeWorkspaceIdentity },
  );
  const resolvedTarget =
    target?.bindingId &&
    target.localProjectId &&
    !isProjectCombinationId(target.localProjectId) &&
    sources.length > 0 &&
    !sources.some((item) => item.localProjectId === target.localProjectId)
      ? { ...target, localProjectId: undefined }
      : target;
  const source =
    findWorktreeManagementProject(
      sources,
      resolvedTarget ?? {
        workspacePath: activeWorkspacePath,
        workspaceIdentity: activeWorkspaceIdentity,
      },
    ) ?? (resolvedTarget ? undefined : sources[0]);
  const projectScopes = useMemo(
    () =>
      source?.members ??
      (resolvedTarget
        ? [
            {
              ...resolvedTarget,
              id: requestedKey || resolvedTarget.workspacePath,
              kind: "workspace" as const,
              label: resolvedTarget.workspacePath,
            },
          ]
        : []),
    [source, resolvedTarget, requestedKey],
  );
  const current =
    projectScopes.find((item) => worktreeManagementScopeKey(item) === requestedKey) ??
    projectScopes[0];
  const scopes = useMemo(() => {
    if (section === "environments") return projectScopes;
    const members = sources.flatMap((project) => project.members);
    // 依据：原选择器只改配置，列表未联动。先解析 attachment，再派生同 Host 范围，不遍历其它远端。
    const lookup = buildWorkspaceServiceLookup(members, base, {
      sessionsById,
      sessionIdByWorkspaceIdentity,
      sessionIdByWorkspacePath,
    });
    return resolveWorktreeManagementScopes(
      members,
      current,
      section === "worktrees" && hostScope,
      lookup,
    );
  }, [
    sources,
    current,
    section,
    projectScopes,
    hostScope,
    base,
    sessionsById,
    sessionIdByWorkspaceIdentity,
    sessionIdByWorkspacePath,
  ]);
  const trees = useSidebarWorktrees(scopes, true);
  // 单目录列表仍需读取所属逻辑项目的协作 owner，不能因隐藏其它成员丢失整组操作。
  const executionLookup = useMemo(
    () =>
      buildWorkspaceServiceLookup(hostScope ? scopes : projectScopes, base, {
        sessionsById,
        sessionIdByWorkspaceIdentity,
        sessionIdByWorkspacePath,
      }),
    [
      hostScope,
      scopes,
      projectScopes,
      base,
      sessionsById,
      sessionIdByWorkspaceIdentity,
      sessionIdByWorkspacePath,
    ],
  );
  const executionSets = useSidebarExecutionSets(
    hostScope ? scopes : projectScopes,
    executionLookup,
  );
  const projects = useMemo(
    () =>
      resolveWorktreeManagementProjects(settings, workspaceTabs, trees.entries, {
        settings,
        workspaceTabs,
        worktreeEntries: trees.entries,
        sessionsById,
        sessionIdByWorkspaceIdentity,
      }),
    [settings, workspaceTabs, trees.entries, sessionsById, sessionIdByWorkspaceIdentity],
  );
  const resolvedGroupTarget =
    target?.bindingId &&
    target.localProjectId &&
    !isProjectCombinationId(target.localProjectId) &&
    projects.length > 0 &&
    !projects.some((item) => item.localProjectId === target.localProjectId)
      ? { ...target, localProjectId: undefined }
      : target;
  const group =
    findWorktreeManagementProject(
      projects,
      resolvedGroupTarget ?? {
        workspacePath: activeWorkspacePath,
        workspaceIdentity: activeWorkspaceIdentity,
      },
    ) ?? (resolvedGroupTarget ? undefined : projects[0]);
  const project =
    group?.members.find((member) => worktreeManagementScopeKey(member) === requestedKey) ??
    group?.members[0];
  const key = project?.workspaceIdentity?.trim() || project?.workspacePath || "";
  const normalizedProjectKey = worktreeManagementScopeKey(project);
  const knownProjectIds = new Set(
    projects.flatMap((item) => (item.localProjectId ? [item.localProjectId] : [])),
  );
  const resolved = trees.lookup.get(key);
  const services = project ? resolved?.services : resolvedGroupTarget ? undefined : base;
  const bindings = trees.entries
    .filter((entry) =>
      scopes.some(
        (member) => worktreeManagementScopeKey(member) === worktreeManagementScopeKey(entry.origin),
      ),
    )
    .map((entry) => entry.binding)
    // 同一物理仓库可被多个逻辑项目引用；当前目录不能混入有明确其它已知 projectId 的工作树。
    .filter(
      (binding) =>
        hostScope ||
        !project?.localProjectId ||
        !binding.projectId ||
        (!isProjectCombinationId(binding.projectId) && !knownProjectIds.has(binding.projectId)) ||
        binding.projectId === project.localProjectId,
    );
  const selected = group
    ? bindings.find(
        // 协作/独立树没有 taskId，两个 undefined 不能判定选中；显式 bindingId 优先。
        (binding) =>
          worktreeManagementScopeKey({
            workspacePath: binding.originalWorkspacePath,
            workspaceIdentity: binding.originalWorkspaceIdentity,
          }) === normalizedProjectKey &&
          (target?.bindingId
            ? binding.id === target.bindingId
            : Boolean(target?.sessionId) && binding.taskId === target?.sessionId),
      )
    : undefined;
  return (
    <div className="min-w-0 space-y-4" data-testid={`settings-${section}-section`}>
      {projects.length ? (
        <WorktreeSettingsContext
          projects={projects}
          group={group}
          project={project}
          hostScope={hostScope}
          showScope={section === "worktrees"}
          onSelect={select}
          onHostScopeChange={setHostScope}
        />
      ) : null}
      {settingsError ? (
        <SettingsNotice tone="destructive" role="alert">
          {String(settingsError)}
        </SettingsNotice>
      ) : null}
      {Object.entries(executionSets.failures).map(([scope, error]) => (
        <SettingsNotice key={scope} tone="destructive" role="alert">
          {scope}: {error}
        </SettingsNotice>
      ))}
      {scopes.flatMap((member) => {
        const error = trees.failures[member.workspaceIdentity?.trim() || member.workspacePath];
        return error
          ? [
              <SettingsNotice
                key={member.workspaceIdentity?.trim() || member.workspacePath}
                tone="destructive"
                role="alert"
              >
                {member.label}: {error}
              </SettingsNotice>,
            ]
          : [];
      })}
      {scopes
        .filter(
          (member) =>
            trees.unavailableScopeKeys.includes(
              member.workspaceIdentity?.trim() || member.workspacePath,
            ) && !trees.failures[member.workspaceIdentity?.trim() || member.workspacePath],
        )
        .map((member) => (
          <SettingsNotice
            key={member.workspaceIdentity?.trim() || member.workspacePath}
            tone="warning"
            role="status"
          >
            {member.label}: {intl.formatMessage({ id: "worktree.sidebarDisconnected" })}
          </SettingsNotice>
        ))}
      {(!group && target ? [intl.formatMessage({ id: "worktree.sidebarDisconnected" })] : []).map(
        (error) => (
          <SettingsNotice key={error} tone="destructive" role="alert">
            {error === "remote-workspace-disconnected"
              ? intl.formatMessage({ id: "worktree.sidebarDisconnected" })
              : error}
          </SettingsNotice>
        ),
      )}
      {services ? (
        <ServiceProvider services={services}>
          <WorktreeSettingsProject
            key={`${group?.localProjectId}:${key}:${section}`}
            section={section}
            hostScope={section === "worktrees" && hostScope}
            view={view}
            onViewChange={(value) => {
              setView(value);
              if ((selected || target?.executionSetId) && project) select(project);
            }}
            bindings={bindings}
            executionSets={executionSets}
            selected={selected}
            navigationTarget={target ?? undefined}
            project={project}
            canSelectDirectory={Boolean(isDesktop && !resolved?.isRemoteWorkspace)}
            loading={Boolean(
              executionSets.loading.length ||
              scopes.some((member) =>
                trees.loadingScopeKeys.includes(
                  member.workspaceIdentity?.trim() || member.workspacePath,
                ),
              ),
            )}
            refresh={async () => {
              await Promise.all([trees.refresh(), executionSets.refresh()]);
            }}
            onSelect={(binding) => {
              setView(!binding && target?.executionSetId ? "executionSets" : "worktrees");
              if (project)
                select(
                  binding
                    ? {
                        ...project,
                        localProjectId:
                          (binding.projectId &&
                          (isProjectCombinationId(binding.projectId) ||
                            knownProjectIds.has(binding.projectId))
                            ? binding.projectId
                            : undefined) ??
                          (group?.members.some(
                            (member) =>
                              worktreeManagementScopeKey(member) ===
                              worktreeManagementScopeKey({
                                workspacePath: binding.originalWorkspacePath,
                                workspaceIdentity: binding.originalWorkspaceIdentity,
                              }),
                          )
                            ? project.localProjectId
                            : undefined),
                        workspacePath: binding.originalWorkspacePath,
                        workspaceIdentity: binding.originalWorkspaceIdentity,
                        bindingId: binding.id,
                      }
                    : project,
                );
            }}
            onSelectExecutionSet={(entry) => {
              setView("executionSets");
              select({
                ...(project && project.localProjectId === entry.snapshot.projectContext.projectId
                  ? {
                      workspacePath: project.workspacePath,
                      workspaceIdentity: project.workspaceIdentity,
                    }
                  : entry.origin),
                localProjectId: entry.snapshot.projectContext.projectId,
                executionSetId: entry.snapshot.id,
                executionSetOrigin: entry.origin,
              });
            }}
            onSectionChange={onSectionChange}
            onCreateTask={(request) => {
              onBack?.();
              onCreateTask?.(request);
            }}
          />
        </ServiceProvider>
      ) : (
        <SettingsNotice tone="warning" role="status">
          {intl.formatMessage({ id: "worktree.sidebarDisconnected" })}
        </SettingsNotice>
      )}
    </div>
  );
}
