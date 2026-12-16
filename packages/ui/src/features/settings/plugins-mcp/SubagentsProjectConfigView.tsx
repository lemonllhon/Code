import type { ReactNode } from "react";
import { Folder, FolderKanban, Plus } from "lucide-react";
import type {
  AgentSummary,
  ModelPlanMutation,
  ModelPlanState,
  RoleTeam,
  RoleTeamMutation,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  SettingsEmptyState,
  SettingsStatusBadge,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PlanBinding } from "../model-plans/PlanBinding.js";
import type { Choice } from "../model-plans/PlanControls.js";
import type { LocalSubagentProjectOption } from "../model-plans/planModelHelpers.js";
import type { PlanNavigation } from "../model-plans/usePlanNavigation.js";
import { RoleGroupTabs, ProjectExclusiveRoles } from "./RoleGroups.js";
import { RoleTeamManager } from "./RoleTeamManager.js";

export interface SubagentsProjectConfigViewProps {
  projects: readonly LocalSubagentProjectOption[];
  selectedProject?: LocalSubagentProjectOption;
  onSelectProject: (key: string) => void;
  teamData?: {
    path: string;
    plans?: ModelPlanState;
    teams: RoleTeam[];
    projectExclusiveRoles?: Record<string, string[]>;
    projectExtraRoles?: Record<string, string[]>;
    projectRoleTeams?: Record<string, string[]>;
    selected: string[];
  };
  switchingProject?: boolean;
  allProjectTeamCounts: ReadonlyMap<string, number>;
  agents: AgentSummary[];
  workspaceOnlyAgents: AgentSummary[];
  pluginWorkspaceGroups: Array<[string, AgentSummary[]]>;
  choices: Choice[];
  navigation: PlanNavigation;
  renderAgentList: (items: AgentSummary[]) => ReactNode;
  renderPluginGroupTitle: (pluginId: string, items: AgentSummary[]) => string;
  onMutatePlan: (change: ModelPlanMutation) => Promise<void>;
  onMutateTeam: (params: RoleTeamMutation) => Promise<void>;
  onAddProjectRole: () => void;
}

export function SubagentsProjectConfigView({
  projects,
  selectedProject,
  onSelectProject,
  teamData,
  switchingProject = false,
  allProjectTeamCounts,
  agents,
  workspaceOnlyAgents,
  pluginWorkspaceGroups,
  choices,
  navigation,
  renderAgentList,
  renderPluginGroupTitle,
  onMutatePlan,
  onMutateTeam,
  onAddProjectRole,
}: SubagentsProjectConfigViewProps) {
  const { intl } = useLCodeIntl();
  const plansState = teamData?.plans;

  function summarizeProject(projectKey: string): string {
    const parts: string[] = [];
    const teamCount = allProjectTeamCounts.get(projectKey) ?? 0;
    if (teamCount > 0) {
      parts.push(
        intl.formatMessage(
          { id: "settings.subagents.projectPicker.summaryTeams" },
          { count: String(teamCount) },
        ),
      );
    }
    const granted = teamData?.projectExclusiveRoles?.[projectKey]?.length;
    if (granted)
      parts.push(intl.formatMessage({ id: "settings.teams.granted" }, { count: granted }));
    const planId = plansState?.projects[projectKey];
    const planName = planId
      ? plansState?.plans.find((plan) => plan.id === planId)?.name
      : undefined;
    if (planName) {
      parts.push(planName);
    }
    if (parts.length === 0) {
      return intl.formatMessage({ id: "settings.subagents.projectPicker.summaryUnconfigured" });
    }
    return parts.join(" · ");
  }

  if (projects.length === 0) {
    return (
      <SettingsEmptyState
        testId="subagents-projects-empty"
        icon={<FolderKanban />}
        title={intl.formatMessage({ id: "settings.subagents.projectPicker.emptyTitle" })}
        description={intl.formatMessage({
          id: "settings.subagents.projectPicker.emptyDescription",
        })}
      />
    );
  }

  const key = selectedProject?.key ?? "";
  const activePath = selectedProject?.workspacePath ?? "";
  // 根因：切换项目时以 teamData.path === activePath 卸载卡片并给子组件绑 path key，造成高度塌陷与重绘闪烁。
  // 修复依据：host 返回的 teamData 已含全部项目的方案绑定与 projectRoleTeams，就地派生目标项目数据并复用组件实例。
  const selectedTeamIds =
    teamData?.path === activePath ? teamData.selected : (teamData?.projectRoleTeams?.[key] ?? []);
  const projectAgents = agents.filter(
    (agent) =>
      agent.scope !== "workspace" || (!switchingProject && agent.projectPath === activePath),
  );
  const visibleWorkspaceAgents = switchingProject ? [] : workspaceOnlyAgents;
  const visiblePluginWorkspaceGroups = switchingProject ? [] : pluginWorkspaceGroups;
  const workspaceRoleCount =
    visibleWorkspaceAgents.length +
    visiblePluginWorkspaceGroups.reduce((total, [, items]) => total + items.length, 0);

  return (
    <div className="space-y-5" data-testid="subagents-project-config-view">
      <SettingsSurfaceCard
        testId="subagents-project-picker"
        icon={<FolderKanban />}
        title={intl.formatMessage({ id: "settings.subagents.projectPicker.title" })}
        description={intl.formatMessage({ id: "settings.subagents.projectPicker.description" })}
        contentClassName="space-y-2.5"
      >
        <div className="flex min-w-0 flex-col gap-2.5 sm:flex-row sm:items-center">
          <Select value={selectedProject?.key ?? ""} onValueChange={onSelectProject}>
            <SelectTrigger
              size="lg"
              aria-label={intl.formatMessage({ id: "settings.subagents.projectPicker.label" })}
              data-testid="subagents-project-select"
              className="w-full min-w-0 sm:w-auto sm:min-w-72 sm:max-w-md"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {projects.map((project) => (
                <SelectItem key={project.key} value={project.key}>
                  <span className="flex min-w-0 items-center gap-2">
                    <Folder
                      className="size-3.5 shrink-0 text-foreground-subtle"
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium">{project.label}</span>
                    <span className="shrink-0 text-ui-xs text-foreground-subtle">
                      · {summarizeProject(project.key)}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {selectedProject ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {selectedProject.opened ? (
                <SettingsStatusBadge tone="success">
                  {intl.formatMessage({ id: "settings.subagents.projectPicker.opened" })}
                </SettingsStatusBadge>
              ) : selectedProject.fromHistory ? (
                <SettingsStatusBadge tone="neutral">
                  {intl.formatMessage({ id: "settings.subagents.projectPicker.history" })}
                </SettingsStatusBadge>
              ) : null}
              <code
                className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtle"
                title={selectedProject.workspacePath}
              >
                {selectedProject.workspacePath}
              </code>
            </div>
          ) : null}
        </div>
      </SettingsSurfaceCard>

      {selectedProject && teamData ? (
        <>
          {teamData.plans ? (
            <PlanBinding
              navigation={navigation}
              projectLabel={selectedProject.label}
              switchingProject={switchingProject}
              exclusiveRoles={teamData.projectExclusiveRoles?.[key]}
              state={teamData.plans}
              teams={teamData.teams}
              selected={selectedTeamIds}
              extraRoles={teamData.projectExtraRoles?.[key]}
              agents={projectAgents}
              workspacePath={activePath}
              workspaceIdentity={selectedProject.workspaceIdentity}
              choices={choices}
              onChange={onMutatePlan}
            />
          ) : null}

          <RoleGroupTabs
            project
            value={navigation.projectGroup}
            onChange={navigation.setProjectGroup}
          />
          {navigation.projectGroup === "teams" ? (
            <RoleTeamManager
              exclusiveRoles={teamData.projectExclusiveRoles?.[key]}
              workspacePath={activePath}
              workspaceIdentity={selectedProject.workspaceIdentity}
              agents={projectAgents}
              teams={teamData.teams}
              selected={selectedTeamIds}
              extraRoles={teamData.projectExtraRoles?.[key]}
              onChange={onMutateTeam}
            />
          ) : (
            <>
              <ProjectExclusiveRoles
                key={key}
                teams={teamData.teams}
                agents={projectAgents}
                selected={teamData.projectExclusiveRoles?.[key] ?? []}
                onChange={(roles) =>
                  onMutateTeam({
                    type: "exclusive",
                    expectedRoles: teamData.projectExclusiveRoles?.[key] ?? [],
                    workspacePath: activePath,
                    workspaceIdentity: selectedProject.workspaceIdentity,
                    roles,
                  })
                }
              />
              <SettingsSurfaceCard
                testId="subagents-project-roles-card"
                title={intl.formatMessage({ id: "settings.subagents.projectRoles.title" })}
                description={intl.formatMessage({
                  id: "settings.subagents.projectRoles.description",
                })}
                badge={
                  <SettingsStatusBadge tone="neutral">{workspaceRoleCount}</SettingsStatusBadge>
                }
                action={
                  <Button type="button" variant="outline" size="sm" onClick={onAddProjectRole}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>{intl.formatMessage({ id: "settings.subagents.createRoleAction" })}</span>
                  </Button>
                }
                contentClassName="space-y-3"
              >
                {workspaceRoleCount === 0 ? (
                  <p className="text-ui-sm text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.subagents.projectRoles.emptyCompact" })}
                  </p>
                ) : (
                  <div className="space-y-4">
                    {visibleWorkspaceAgents.length > 0
                      ? renderAgentList(visibleWorkspaceAgents)
                      : null}
                    {visiblePluginWorkspaceGroups.map(([pluginId, items]) => (
                      <div key={pluginId} className="space-y-2">
                        <div className="text-ui-sm font-medium text-foreground-subtle">
                          {renderPluginGroupTitle(pluginId, items)}
                        </div>
                        {renderAgentList(items)}
                      </div>
                    ))}
                  </div>
                )}
              </SettingsSurfaceCard>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
