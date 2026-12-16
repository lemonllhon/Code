import { ProjectPlanConfig } from "./ProjectPlanConfig.js";
import { WorkspacePlanPicker } from "./WorkspacePlanPicker.js";
import { Layers } from "lucide-react";
import { resolveModelPlanPolicy, type AgentSummary, type RoleTeam } from "@lcode/shared";
import { resolveTeamRoles, teamAllowsRole } from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import { SettingsSurfaceCard } from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, type Choice, type PlanProps } from "./PlanControls.js";
import { PlanPreview } from "./PlanPreview.js";
import type { PlanNavigation } from "./usePlanNavigation.js";

export function PlanBinding({
  workspacePath,
  agents,
  state,
  onChange,
  navigation,
  teams = [],
  selected = [],
  extraRoles = [],
  exclusiveRoles = [],
  projectLabel,
  switchingProject,
  workspaceIdentity,
  choices = [],
}: PlanProps & {
  navigation: PlanNavigation;
  workspacePath: string;
  agents: AgentSummary[];
  teams?: RoleTeam[];
  selected?: string[];
  extraRoles?: string[];
  exclusiveRoles?: string[];
  projectLabel?: string;
  switchingProject?: boolean;
  workspaceIdentity?: string;
  choices?: Choice[];
}) {
  const t = usePlanLabels();
  const key = workspaceIdentity?.trim() || workspacePath;
  const policy = resolveModelPlanPolicy(state, key);
  const roles = resolveTeamRoles(
    {
      roleTeams: teams,
      projectExclusiveRoles: { [key]: exclusiveRoles },
      projectRoleTeams: { [key]: selected },
      projectExtraRoles: { [key]: extraRoles },
    },
    key,
  );
  const preview = agents.filter((item) => item.enabled && teamAllowsRole(roles, item.name));

  const visibleNames = new Set(preview.map((agent) => agent.name.toLowerCase()));
  if (!workspacePath) return null;
  return (
    <SettingsSurfaceCard
      icon={<Layers />}
      title={t("project")}
      description={t("projectDescription")}
      action={
        <Button type="button" size="sm" variant="outline" onClick={navigation.managePlans}>
          {t("manage")}
        </Button>
      }
      testId="project-model-plan-card"
      contentClassName="space-y-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <WorkspacePlanPicker
          key={key}
          workspaceIdentity={workspaceIdentity}
          workspacePath={workspacePath}
          state={state}
          onChange={onChange}
          testId="project-plan-select"
        />
        <PlanPreview policy={policy} agents={preview} choices={choices} />
        <ProjectPlanConfig
          key={"config-" + key}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          label={projectLabel || workspacePath}
          disabled={switchingProject}
          agents={preview}
          plan={policy.plan}
          state={state}
          choices={choices}
          teams={teams.filter(
            (team) =>
              (team.exclusive || !selected.length || selected.includes(team.id)) &&
              team.roles.some((name) => visibleNames.has(name.toLowerCase())),
          )}
          onChange={onChange}
        />
      </div>
    </SettingsSurfaceCard>
  );
}
