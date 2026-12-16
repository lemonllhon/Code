import { Eye } from "lucide-react";
import {
  findPlanRule,
  resolvePlanFallback,
  resolvePlanRoleRule,
  type AgentSummary,
  type ModelPlanPolicy,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { isCoreBuiltInSubagentName } from "@lcode/shared/specialist-role-presets";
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
}: {
  policy: ModelPlanPolicy;
  agents: AgentSummary[];
  choices?: readonly Choice[];
}) {
  const t = usePlanLabels();
  const { intl, locale } = useLCodeIntl();
  const { plan } = policy;
  const core = agents.filter((agent) => isCoreBuiltInSubagentName(agent.name)).length;
  if (!agents.length) return null;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full gap-2 sm:w-auto"
          data-testid="plan-preview-toggle"
        >
          <Eye aria-hidden="true" />
          {t("preview")}
          <SettingsStatusBadge>{agents.length}</SettingsStatusBadge>
        </Button>
      </DialogTrigger>
      <DialogContent className="flex flex-col overflow-hidden md:max-w-2xl">
        <DialogHeader className="pr-8">
          <DialogTitle>{t("preview")}</DialogTitle>
          <DialogDescription>
            {t("counts", { core, roles: agents.length - core })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="divide-y divide-border/70 rounded-lg border border-border/80 bg-surface/25">
            {agents.map((agent) => {
              const rule = resolvePlanRoleRule(policy, agent.id, agent.modelSelection);
              const name = resolvePlanAgentDisplayName(agent, agent.id, locale);
              const fromPlan = Boolean(
                plan && (findPlanRule(plan, agent.id) || rule.mode !== "fixed"),
              );
              const source =
                fromPlan && plan
                  ? plan.name
                  : rule.mode === "fixed" || (rule.mode === "parent" && rule.reasoningLevel)
                    ? t("legacy")
                    : t("parent");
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
              } else {
                const info = formatPlanSelectionDisplay(rule.selection, choices, intl);
                detail = `${t("defaultModel")} · ${info.providerLabel} / ${info.summary}`;
              }
              const backup = resolvePlanFallback(plan, rule);
              if (backup) {
                const info = formatPlanSelectionDisplay(backup, choices, intl);
                detail += " · " + t("fallback") + " " + info.providerLabel + " / " + info.summary;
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
                    <span className="min-w-0 wrap-anywhere text-ui-sm font-medium text-foreground">
                      {name}
                    </span>
                    <SettingsStatusBadge
                      className="max-w-1/2 whitespace-normal wrap-anywhere"
                      tone={fromPlan ? "brand" : "neutral"}
                    >
                      {source}
                    </SettingsStatusBadge>
                  </div>
                  <p className="min-w-0 wrap-anywhere text-ui-xs text-foreground-subtle sm:text-right">
                    {detail}
                  </p>
                </div>
              );
            })}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
