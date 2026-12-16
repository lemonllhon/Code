import {
  resolvePlanRoleRule,
  selectPlanTier,
  type ModelPlanPolicy,
  type AgentSummary,
  type ModelSelection,
} from "@lcode/shared";
import { findSpecialistRolePreset } from "@lcode/shared/specialist-role-presets";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { usePlanLabels } from "./PlanControls.js";

function describe(selection: ModelSelection) {
  return [
    selection.providerId,
    selection.modelId,
    selection.options?.reasoningLevel,
    selection.options?.speed,
  ]
    .filter(Boolean)
    .join(" / ");
}

export function PlanPreview({
  policy,
  agents,
}: {
  policy: ModelPlanPolicy;
  agents: AgentSummary[];
}) {
  const t = usePlanLabels();
  const { locale } = useLCodeIntl();
  const { plan } = policy;
  if (!agents.length) return null;
  return (
    <details className="w-full min-w-0">
      <summary className="cursor-pointer py-1">
        {t("preview")} ({agents.length})
      </summary>
      <div className="divide-y divide-border">
        {agents.map((agent) => {
          const rule = resolvePlanRoleRule(policy, agent.id, agent.modelSelection);
          const preset =
            agent.source === "built-in" ? findSpecialistRolePreset(agent.name) : undefined;
          const name = preset
            ? locale.startsWith("zh")
              ? preset.labelZh
              : preset.labelEn
            : agent.name;
          const source =
            plan && (plan.roleRules?.[agent.id] || rule.mode === "smart") ? plan.name : t("source");
          let detail: string;
          if (rule.mode === "fixed") detail = t("specific") + " · " + describe(rule.selection);
          else if (rule.mode === "parent" || !plan)
            detail = [t("parent"), rule.mode === "parent" && rule.reasoningLevel]
              .filter(Boolean)
              .join(" · ");
          else if (rule.mode === "smart") {
            const models = (["low", "medium", "high"] as const).map((level) =>
              describe(plan[selectPlanTier(plan.preference, agent.name, level)]),
            );
            detail = t("smart") + " (" + t("sequence") + ") · " + models.join(" → ");
          } else detail = t(rule.mode) + " · " + describe(plan[rule.mode]);
          return (
            <div
              className="break-all py-2"
              key={agent.id}
              data-testid={"effective-plan-" + agent.id}
            >
              <strong>{name}</strong> · {source}
              <p className="text-ui-caption text-foreground-subtle">{detail}</p>
            </div>
          );
        })}
      </div>
    </details>
  );
}
