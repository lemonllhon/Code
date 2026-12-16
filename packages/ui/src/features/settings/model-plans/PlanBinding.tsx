import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import {
  resolveModelPlanPolicy,
  type AgentSummary,
  type ModelPlanMutation,
  type RoleTeam,
} from "@lcode/shared";
import { resolveTeamRoles, teamAllowsRole } from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { usePlanLabels, type Choice, type PlanProps } from "./PlanControls.js";
import { PlanPreview } from "./PlanPreview.js";
import type { PlanNavigation } from "./usePlanNavigation.js";

const FOLLOW_GLOBAL_VALUE = "__follow_global__";

export function PlanBinding({
  workspacePath,
  agents,
  state,
  onChange,
  navigation,
  teams = [],
  selected = [],
  choices = [],
}: PlanProps & {
  navigation: PlanNavigation;
  workspacePath: string;
  agents: AgentSummary[];
  teams?: RoleTeam[];
  selected?: string[];
  choices?: readonly Choice[];
}) {
  const t = usePlanLabels();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // 组件就地切换项目时不卸载，切换后重置上次错误提示。
  useEffect(() => {
    setFailed(false);
  }, [workspacePath]);
  const globalName = state.plans.find((plan) => plan.id === state.defaultId)?.name ?? t("parent");
  const policy = resolveModelPlanPolicy(state, workspacePath);
  const roles = resolveTeamRoles(
    { roleTeams: teams, projectRoleTeams: { [workspacePath]: selected } },
    workspacePath,
  );
  const preview = agents.filter((item) => item.enabled && teamAllowsRole(roles, item.name));

  async function save(change: ModelPlanMutation) {
    setBusy(true);
    setFailed(false);
    try {
      await onChange(change);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (!workspacePath) return null;
  const projectPlanId = state.projects[workspacePath] ?? "";
  const activePlanName = policy.plan?.name ?? t("parent");
  return (
    <SettingsSurfaceCard
      icon={<Layers />}
      title={t("project")}
      description={t("projectDescription")}
      badge={
        <SettingsStatusBadge tone={projectPlanId ? "brand" : "neutral"}>
          {activePlanName}
        </SettingsStatusBadge>
      }
      action={
        <Button type="button" size="sm" variant="outline" onClick={navigation.managePlans}>
          {t("manage")}
        </Button>
      }
      testId="project-model-plan-card"
      contentClassName="space-y-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <Select
          disabled={busy}
          value={projectPlanId || FOLLOW_GLOBAL_VALUE}
          onValueChange={(nextValue) =>
            void save({
              type: "project",
              workspacePath,
              id: nextValue === FOLLOW_GLOBAL_VALUE ? undefined : nextValue,
            })
          }
        >
          <SelectTrigger
            size="lg"
            aria-label={t("project")}
            data-testid="project-plan-select"
            className="w-full min-w-0 sm:w-auto sm:min-w-60 sm:max-w-96"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectItem value={FOLLOW_GLOBAL_VALUE}>
              {t("global")} · {globalName}
            </SelectItem>
            {state.plans.map((plan) => (
              <SelectItem key={plan.id} value={plan.id}>
                {plan.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <PlanPreview policy={policy} agents={preview} choices={choices} />
      </div>

      {failed ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {t("error")}
        </SettingsNotice>
      ) : null}
    </SettingsSurfaceCard>
  );
}
