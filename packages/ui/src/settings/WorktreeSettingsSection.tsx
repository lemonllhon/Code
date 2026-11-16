import { WorktreeSettingsProject } from "./WorktreeSettingsProject.js";
import { useMemo } from "react";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useSidebarWorktrees } from "@/hooks/useSidebarWorktrees.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { resolveWorktreeManagementProjects } from "@/lib/worktreeManagementProjects.js";
import { useSidebarExecutionSets } from "@/hooks/useSidebarExecutionSets.js";
import { useWorktreeSettingsNavigation } from "@/store/worktreeSidebarStore.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select.js";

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
  const base = useBaseWorkspaceServices();
  const { settings, error: settingsError } = useSettings(base);
  const sessionsById = useRemoteWorkspaceSessionStore((state) => state.sessionsById);
  const sessionIdByWorkspaceIdentity = useRemoteWorkspaceSessionStore(
    (state) => state.sessionIdByWorkspaceIdentity,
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
  const requestedKey = target
    ? target.workspaceIdentity?.trim() || target.workspacePath
    : activeWorkspaceIdentity?.trim() || activeWorkspacePath;
  const source =
    sources.find((project) =>
      project.members.some(
        (member) => (member.workspaceIdentity?.trim() || member.workspacePath) === requestedKey,
      ),
    ) ?? (target ? undefined : sources[0]);
  // 管理保存项目不要求打开标签；只读取当前项目，不能为选择器遍历每个远端/磁盘仓库。
  const scopes = useMemo(
    () =>
      source?.members ??
      (target
        ? [
            {
              ...target,
              id: requestedKey!,
              kind: "workspace" as const,
              label: target.workspacePath,
            },
          ]
        : []),
    [source, target, requestedKey],
  );
  const trees = useSidebarWorktrees(scopes, true);
  const executionSets = useSidebarExecutionSets(scopes, trees.lookup);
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
  const group =
    projects.find((item) =>
      item.members.some(
        (member) => (member.workspaceIdentity?.trim() || member.workspacePath) === requestedKey,
      ),
    ) ?? (target ? undefined : projects[0]);
  const project =
    group?.members.find(
      (member) => (member.workspaceIdentity?.trim() || member.workspacePath) === requestedKey,
    ) ?? group?.members[0];
  const key = project?.workspaceIdentity?.trim() || project?.workspacePath || "";
  const resolved = trees.lookup.get(key);
  const services = project ? resolved?.services : target ? undefined : base;
  const bindings = trees.entries
    .filter((entry) =>
      group?.members.some(
        (member) =>
          (member.workspaceIdentity?.trim() || member.workspacePath) ===
          (entry.origin.workspaceIdentity?.trim() || entry.origin.workspacePath),
      ),
    )
    .map((entry) => entry.binding);
  const selected = group
    ? bindings.find(
        // 协作/独立树没有 taskId，两个 undefined 不能判定选中；显式 bindingId 优先。
        (binding) =>
          (binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath) === key &&
          (target?.bindingId
            ? binding.id === target.bindingId
            : Boolean(target?.sessionId) && binding.taskId === target?.sessionId),
      )
    : undefined;
  const text = (key: string) => intl.formatMessage({ id: `settings.worktrees.${key}` });
  return (
    <div className="min-w-0 space-y-4" data-testid={`settings-${section}-section`}>
      {projects.length ? (
        <div
          className="flex min-w-0 items-center gap-2 text-ui-sm"
          data-testid="coding-project-context"
        >
          <span className="shrink-0 text-foreground-subtle">{text("project")}</span>
          {projects.length === 1 ? (
            <span
              className="min-w-0 truncate font-medium"
              title={project?.workspacePath ?? target?.workspacePath}
            >
              {group?.label ?? target?.workspacePath}
            </span>
          ) : (
            <Select
              value={group?.workspaceIdentity?.trim() || group?.workspacePath || ""}
              onValueChange={(value) => {
                const project = projects.find(
                  (item) => (item.workspaceIdentity?.trim() || item.workspacePath) === value,
                );
                if (project) select(project.members[0]!);
              }}
            >
              <SelectTrigger
                variant="ghost"
                size="sm"
                className="max-w-64 text-ui-sm"
                aria-label={text("project")}
                title={project?.workspacePath}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem
                    key={project.workspaceIdentity?.trim() || project.workspacePath}
                    value={project.workspaceIdentity?.trim() || project.workspacePath}
                  >
                    <span className="block truncate" title={project.workspacePath}>
                      {project.label}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      ) : null}
      {group && group.members.length > 1 ? (
        <Select
          value={key}
          onValueChange={(value) => {
            const member = group.members.find(
              (item) => (item.workspaceIdentity?.trim() || item.workspacePath) === value,
            );
            if (member) select(member);
          }}
        >
          <SelectTrigger
            aria-label={text("memberDirectory")}
            className="w-full min-w-0"
            title={project?.workspacePath}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {group.members.map((member) => (
              <SelectItem
                key={member.workspaceIdentity?.trim() || member.workspacePath}
                value={member.workspaceIdentity?.trim() || member.workspacePath}
              >
                <span className="block truncate" title={member.workspacePath}>
                  {member.workspacePath}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {settingsError ? (
        <p role="alert" className="break-words text-ui-sm text-destructive">
          {String(settingsError)}
        </p>
      ) : null}
      {group?.members.flatMap((member) => {
        const error = trees.failures[member.workspaceIdentity?.trim() || member.workspacePath];
        return error
          ? [
              <p
                key={member.workspaceIdentity?.trim() || member.workspacePath}
                role="alert"
                className="break-all text-ui-sm text-destructive"
              >
                {member.label}: {error}
              </p>,
            ]
          : [];
      })}
      {group?.members
        .filter(
          (member) =>
            trees.unavailableScopeKeys.includes(
              member.workspaceIdentity?.trim() || member.workspacePath,
            ) && !trees.failures[member.workspaceIdentity?.trim() || member.workspacePath],
        )
        .map((member) => (
          <p
            key={member.workspaceIdentity?.trim() || member.workspacePath}
            role="status"
            className="break-all text-ui-sm text-foreground-subtle"
          >
            {member.label}: {intl.formatMessage({ id: "worktree.sidebarDisconnected" })}
          </p>
        ))}
      {(!group && target ? [intl.formatMessage({ id: "worktree.sidebarDisconnected" })] : []).map(
        (error) => (
          <p key={error} role="alert" className="break-words text-ui-sm text-destructive">
            {error === "remote-workspace-disconnected"
              ? intl.formatMessage({ id: "worktree.sidebarDisconnected" })
              : error}
          </p>
        ),
      )}
      {services ? (
        <ServiceProvider services={services}>
          <WorktreeSettingsProject
            key={`${key}:${section}`}
            section={section}
            bindings={bindings}
            executionSets={executionSets}
            selected={selected}
            navigationTarget={target ?? undefined}
            project={project}
            canSelectDirectory={Boolean(isDesktop && !resolved?.isRemoteWorkspace)}
            loading={Boolean(
              group?.members.some((member) =>
                trees.loadingScopeKeys.includes(
                  member.workspaceIdentity?.trim() || member.workspacePath,
                ),
              ),
            )}
            refresh={async () => {
              await Promise.all([trees.refresh(), executionSets.refresh()]);
            }}
            onSelect={(binding) =>
              project &&
              select(
                binding
                  ? {
                      ...project,
                      workspacePath: binding.originalWorkspacePath,
                      workspaceIdentity: binding.originalWorkspaceIdentity,
                      bindingId: binding.id,
                    }
                  : project,
              )
            }
            onSectionChange={onSectionChange}
            onCreateTask={(request) => {
              onBack?.();
              onCreateTask?.(request);
            }}
          />
        </ServiceProvider>
      ) : (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "worktree.sidebarDisconnected" })}
        </p>
      )}
    </div>
  );
}
