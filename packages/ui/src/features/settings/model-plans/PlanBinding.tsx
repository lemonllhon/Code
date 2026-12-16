import { useEffect, useMemo, useState } from "react";
import { Layers, SlidersHorizontal } from "lucide-react";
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
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { usePlanLabels, type Choice, type PlanProps } from "./PlanControls.js";
import { formatPlanReasoningLabel, resolvePlanAgentDisplayName } from "./planModelHelpers.js";
import { PlanPreview } from "./PlanPreview.js";
import type { PlanNavigation } from "./usePlanNavigation.js";

const FOLLOW_GLOBAL_VALUE = "__follow_global__";
const FOLLOW_PARENT_LEVEL = "__follow_parent_level__";

export function PlanBinding({
  workspacePath,
  agents,
  state,
  onChange,
  navigation,
  levels = [],
  teams = [],
  selected = [],
  choices = [],
}: PlanProps & {
  navigation: PlanNavigation;
  workspacePath: string;
  agents: AgentSummary[];
  levels?: string[];
  teams?: RoleTeam[];
  selected?: string[];
  choices?: readonly Choice[];
}) {
  const { intl, locale } = useLCodeIntl();
  const t = usePlanLabels();
  const { agentId, setAgentId } = navigation;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // 组件就地切换项目时不卸载，切换后重置上次错误提示。
  useEffect(() => {
    setFailed(false);
  }, [workspacePath]);
  const agent = agents.find((item) => item.id === agentId) ?? agents[0];
  const inherit = agent && state.inherit[agent.id];
  const globalName = state.plans.find((plan) => plan.id === state.defaultId)?.name ?? t("parent");
  const policy = resolveModelPlanPolicy(state, workspacePath);
  const hasRule = !workspacePath && agent && policy.plan?.roleRules?.[agent.id];
  const roles = resolveTeamRoles(
    { roleTeams: teams, projectRoleTeams: { [workspacePath]: selected } },
    workspacePath,
  );
  const preview = workspacePath
    ? agents.filter((item) => item.enabled && teamAllowsRole(roles, item.name))
    : agents.filter((item) => item === agent);
  const uniqueLevels = useMemo(
    () =>
      Array.from(
        new Set([...levels, ...(inherit?.reasoningLevel ? [inherit.reasoningLevel] : [])]),
      ),
    [inherit?.reasoningLevel, levels],
  );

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

  if (workspacePath) {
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
        </div>

        <PlanPreview policy={policy} agents={preview} choices={choices} />

        {failed ? (
          <SettingsNotice tone="destructive" surface="inset" role="alert">
            {t("error")}
          </SettingsNotice>
        ) : null}
      </SettingsSurfaceCard>
    );
  }

  return (
    <SettingsSurfaceCard
      icon={<SlidersHorizontal />}
      title={t("default")}
      description={t("roleExceptionDescription")}
      badge={
        <SettingsStatusBadge tone={state.defaultId ? "brand" : "neutral"}>
          {t("default")} · {globalName}
        </SettingsStatusBadge>
      }
      action={
        <Button type="button" size="sm" variant="outline" onClick={navigation.managePlans}>
          {t("manage")}
        </Button>
      }
      testId="global-model-plan-card"
      contentClassName="space-y-3"
    >
      {agent ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Select disabled={busy} value={agent.id} onValueChange={setAgentId}>
            <SelectTrigger
              size="lg"
              aria-label={t("role")}
              data-testid="role-exception-agent-select"
              className="w-full min-w-0 sm:w-auto sm:min-w-56 sm:max-w-80"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              {agents.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {resolvePlanAgentDisplayName(item, item.id, locale)} ·{" "}
                  {item.modelSelection
                    ? item.modelSelection.modelId
                    : state.inherit[item.id]
                      ? t("parent")
                      : t("follow")}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {agent.modelSelection ? (
            <span className="text-ui-sm text-foreground-subtle">{t("fixed")}</span>
          ) : (
            <>
              <Select
                disabled={busy}
                value={inherit ? "parent" : "follow"}
                onValueChange={(nextValue) =>
                  void save({
                    type: "inherit",
                    agentId: agent.id,
                    enabled: nextValue === "parent",
                  })
                }
              >
                <SelectTrigger
                  size="lg"
                  aria-label={t("follow")}
                  data-testid="role-exception-mode-select"
                  className="min-w-32 max-w-full"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="follow">{t("follow")}</SelectItem>
                  <SelectItem value="parent">{t("parent")}</SelectItem>
                </SelectContent>
              </Select>

              {inherit ? (
                <Select
                  disabled={busy}
                  value={inherit.reasoningLevel ?? FOLLOW_PARENT_LEVEL}
                  onValueChange={(nextValue) =>
                    void save({
                      type: "inherit",
                      agentId: agent.id,
                      enabled: true,
                      reasoningLevel: nextValue === FOLLOW_PARENT_LEVEL ? undefined : nextValue,
                    })
                  }
                >
                  <SelectTrigger
                    size="lg"
                    aria-label={t("reasoningLevel")}
                    data-testid="role-exception-reasoning-select"
                    className="min-w-36 max-w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value={FOLLOW_PARENT_LEVEL}>{t("level")}</SelectItem>
                    {uniqueLevels.map((level) => (
                      <SelectItem key={level} value={level}>
                        {formatPlanReasoningLabel(intl, level)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {hasRule && policy.plan ? (
        <SettingsNotice tone="info" surface="inset" role="note">
          {t("rulePriority")} · {policy.plan.name}
        </SettingsNotice>
      ) : null}

      <PlanPreview policy={policy} agents={preview} choices={choices} />

      {failed ? (
        <SettingsNotice tone="destructive" surface="inset" role="alert">
          {t("error")}
        </SettingsNotice>
      ) : null}
    </SettingsSurfaceCard>
  );
}
