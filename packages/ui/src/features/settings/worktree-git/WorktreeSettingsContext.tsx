import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type { WorktreeManagementProject } from "@/features/worktree/model/worktreeManagementProjects.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";

const scopeKey = (scope: WorkspaceTabState) =>
  scope.workspaceIdentity?.trim() || scope.workspacePath;
const projectKey = (project: WorktreeManagementProject) =>
  JSON.stringify([project.localProjectId, scopeKey(project)]);

export function WorktreeSettingsContext({
  projects,
  group,
  project,
  hostScope,
  showScope,
  onSelect,
  onHostScopeChange,
}: {
  projects: WorktreeManagementProject[];
  group?: WorktreeManagementProject;
  project?: WorkspaceTabState;
  hostScope: boolean;
  showScope: boolean;
  onSelect(project: WorkspaceTabState): void;
  onHostScopeChange(value: boolean): void;
}) {
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: key });
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2.5 rounded-xl border border-card-border bg-card px-4 py-3 text-ui-sm"
      data-testid="coding-project-context"
    >
      <span className="shrink-0 font-medium text-foreground-subtle">
        {text("settings.worktrees.project")}
      </span>
      {projects.length === 1 ? (
        <span
          className="min-w-0 max-w-56 truncate font-medium text-foreground"
          title={project?.workspacePath}
        >
          {group?.label}
        </span>
      ) : (
        <Select
          value={group ? projectKey(group) : ""}
          onValueChange={(value) => {
            const member = projects.find((item) => projectKey(item) === value)?.members[0];
            if (member) onSelect(member);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-56 text-ui-sm"
            aria-label={text("settings.worktrees.project")}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {projects.map((item) => (
              <SelectItem key={projectKey(item)} value={projectKey(item)}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {group && group.members.length > 1 ? (
        <Select
          value={project ? scopeKey(project) : ""}
          onValueChange={(value) => {
            const member = group.members.find((item) => scopeKey(item) === value);
            if (member) onSelect(member);
          }}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-64 min-w-0 text-ui-sm"
            aria-label={text("settings.worktrees.memberDirectory")}
            title={project?.workspacePath}
          >
            <SelectValue>{project?.label}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {group.members.map((member) => (
              <SelectItem key={scopeKey(member)} value={scopeKey(member)}>
                <span className="block truncate" title={member.workspacePath}>
                  {member.workspacePath}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {showScope ? (
        <Select
          value={hostScope ? "host" : "project"}
          onValueChange={(value) => onHostScopeChange(value === "host")}
        >
          <SelectTrigger
            size="sm"
            className="w-auto max-w-full text-ui-sm"
            aria-label={text("worktree.flex.scope")}
            data-testid="worktree-management-scope"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="project">{text("worktree.flex.scope.project")}</SelectItem>
            <SelectItem value="host">{text("worktree.flex.scope.host")}</SelectItem>
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
