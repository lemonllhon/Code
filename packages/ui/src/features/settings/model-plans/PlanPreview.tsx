import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  resolvePlanRoleRule,
  selectPlanTier,
  type AgentSummary,
  type ModelPlanPolicy,
} from "@lcode/shared";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { usePlanLabels, type Choice } from "./PlanControls.js";
import {
  formatPlanReasoningLabel,
  formatPlanSelectionDisplay,
  resolvePlanAgentDisplayName,
} from "./planModelHelpers.js";

export function PlanPreview({
  policy,
  agents,
  choices = [],
  defaultOpen = false,
}: {
  policy: ModelPlanPolicy;
  agents: AgentSummary[];
  choices?: readonly Choice[];
  defaultOpen?: boolean;
}) {
  const t = usePlanLabels();
  const { intl, locale } = useLCodeIntl();
  const [open, setOpen] = useState(defaultOpen);
  const { plan } = policy;
  if (!agents.length) return null;

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="w-full min-w-0">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          data-testid="plan-preview-toggle"
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface/40 px-3 py-2 text-left text-ui-sm font-medium text-foreground transition-colors hover:bg-hover"
        >
          <span className="flex min-w-0 items-center gap-2">
            {open ? (
              <ChevronDown
                className="size-3.5 shrink-0 text-foreground-subtle"
                aria-hidden="true"
              />
            ) : (
              <ChevronRight
                className="size-3.5 shrink-0 text-foreground-subtle"
                aria-hidden="true"
              />
            )}
            <span className="truncate">{t("preview")}</span>
            <SettingsStatusBadge tone="neutral">{agents.length}</SettingsStatusBadge>
          </span>
          {plan ? (
            <span className="shrink-0 truncate text-ui-xs font-normal text-foreground-subtle">
              {plan.name}
            </span>
          ) : null}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 overflow-hidden rounded-lg border border-border/80 bg-surface/25 divide-y divide-border/70">
          {agents.map((agent) => {
            const rule = resolvePlanRoleRule(policy, agent.id, agent.modelSelection);
            const name = resolvePlanAgentDisplayName(agent, agent.id, locale);
            const fromPlan = Boolean(plan && (plan.roleRules?.[agent.id] || rule.mode === "smart"));
            const source = fromPlan && plan ? plan.name : t("source");
            let detail: string;
            if (rule.mode === "fixed") {
              const info = formatPlanSelectionDisplay(rule.selection, choices, intl);
              detail = `${t("specific")} · ${info.providerLabel} / ${info.summary}`;
            } else if (rule.mode === "parent" || !plan) {
              const reasoning =
                rule.mode === "parent" && rule.reasoningLevel
                  ? formatPlanReasoningLabel(intl, rule.reasoningLevel)
                  : undefined;
              detail = [t("parent"), reasoning].filter(Boolean).join(" · ");
            } else if (rule.mode === "smart") {
              const models = (["low", "medium", "high"] as const).map((level) => {
                const selection = plan[selectPlanTier(plan.preference, agent.name, level)];
                return formatPlanSelectionDisplay(selection, choices, intl).summary;
              });
              detail = `${t("smart")} (${t("sequence")}) · ${models.join(" → ")}`;
            } else {
              const info = formatPlanSelectionDisplay(plan[rule.mode], choices, intl);
              detail = `${t(rule.mode)} · ${info.providerLabel} / ${info.summary}`;
            }
            return (
              <div
                key={agent.id}
                data-testid={"effective-plan-" + agent.id}
                className="flex min-w-0 flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      agent.color ? SUBAGENT_COLOR_CLASS[agent.color] : "bg-foreground-subtlest",
                    )}
                  />
                  <span className="truncate text-ui-sm font-medium text-foreground">{name}</span>
                  <SettingsStatusBadge tone={fromPlan ? "brand" : "neutral"}>
                    {source}
                  </SettingsStatusBadge>
                </div>
                <p className="min-w-0 break-words text-ui-xs text-foreground-subtle sm:text-right">
                  {detail}
                </p>
              </div>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
