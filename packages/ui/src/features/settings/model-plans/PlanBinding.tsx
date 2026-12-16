import { Button } from "@/components/ui/button.js";
import type { PlanNavigation } from "./usePlanNavigation.js";
import { useState } from "react";
import { PlanPreview } from "./PlanPreview.js";
import { resolveTeamRoles, teamAllowsRole } from "@lcode/shared/specialist-role-presets";
import {
  resolveModelPlanPolicy,
  type RoleTeam,
  type AgentSummary,
  type ModelPlanMutation,
} from "@lcode/shared";
import { selectStyle, usePlanLabels, type PlanProps } from "./PlanControls.js";

export function PlanBinding({
  workspacePath,
  agents,
  state,
  onChange,
  navigation,
  levels = [],
  teams = [],
  selected = [],
}: PlanProps & {
  navigation: PlanNavigation;
  workspacePath: string;
  agents: AgentSummary[];
  levels?: string[];
  teams?: RoleTeam[];
  selected?: string[];
}) {
  const t = usePlanLabels();
  const { agentId, setAgentId } = navigation;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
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
  return (
    <fieldset disabled={busy} className="my-3 flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
      {workspacePath ? (
        <label className="flex min-w-0 flex-wrap items-center gap-2">
          {t("project")}
          <select
            className={selectStyle}
            value={state.projects[workspacePath] ?? ""}
            onChange={(e) =>
              void save({ type: "project", workspacePath, id: e.target.value || undefined })
            }
          >
            <option value="">
              {t("global")} · {globalName}
            </option>
            {state.plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        agent && (
          <>
            <label className="flex min-w-0 flex-wrap items-center gap-2">
              {t("role")}
              <select
                className={selectStyle}
                value={agent.id}
                onChange={(e) => setAgentId(e.target.value)}
              >
                {agents.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ·{" "}
                    {item.modelSelection
                      ? item.modelSelection.modelId
                      : state.inherit[item.id]
                        ? t("parent")
                        : t("follow")}
                  </option>
                ))}
              </select>
            </label>
            {agent.modelSelection ? (
              <span className="text-muted-foreground">{t("fixed")}</span>
            ) : (
              <>
                <select
                  aria-label={t("follow")}
                  className={selectStyle}
                  value={inherit ? "parent" : "follow"}
                  onChange={(e) =>
                    void save({
                      type: "inherit",
                      agentId: agent.id,
                      enabled: e.target.value === "parent",
                    })
                  }
                >
                  <option value="follow">{t("follow")}</option>
                  <option value="parent">{t("parent")}</option>
                </select>
                {inherit && (
                  <select
                    aria-label={t("reasoningLevel")}
                    className={selectStyle}
                    value={inherit.reasoningLevel ?? ""}
                    onChange={(e) =>
                      void save({
                        type: "inherit",
                        agentId: agent.id,
                        enabled: true,
                        reasoningLevel: e.target.value || undefined,
                      })
                    }
                  >
                    <option value="">{t("level")}</option>
                    {Array.from(
                      new Set([
                        ...levels,
                        ...(inherit.reasoningLevel ? [inherit.reasoningLevel] : []),
                      ]),
                    ).map((level) => (
                      <option key={level}>{level}</option>
                    ))}
                  </select>
                )}
              </>
            )}
          </>
        )
      )}
      {!workspacePath && agent && !agent.modelSelection && !inherit && (
        <span className="min-w-0 break-all text-ui-caption text-muted-foreground">
          {t("default")} · {globalName}
        </span>
      )}
      <Button type="button" size="sm" variant="outline" onClick={navigation.managePlans}>
        {t("manage")}
      </Button>
      {hasRule && (
        <span className="w-full break-all text-ui-caption text-foreground-subtle">
          {t("rulePriority")} · {policy.plan?.name}
        </span>
      )}
      <PlanPreview policy={policy} agents={preview} />
      {failed && <span role="alert">{t("error")}</span>}
    </fieldset>
  );
}
