import { useMemo } from "react";
import { X } from "lucide-react";
import type { ModelPlanRoleRule } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Tier, usePlanLabels, type Choice } from "./PlanControls.js";
import { formatPlanReasoningLabel } from "./planModelHelpers.js";

const STRATEGIES = ["default", "parent", "fixed"] as const;
const FOLLOW_PARENT_LEVEL = "__follow_parent__";

export function RuleStrategyControl({
  label,
  inheritsRule,
  rule,
  choices,
  update,
  testIdPrefix,
}: {
  label: string;
  inheritsRule?: boolean;
  rule?: ModelPlanRoleRule;
  choices: Choice[];
  update: (rule?: ModelPlanRoleRule) => void;
  testIdPrefix: string;
}) {
  const t = usePlanLabels();
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      <Select
        value={rule?.mode ?? "default"}
        onValueChange={(nextValue) => {
          const mode = STRATEGIES.find((value) => value === nextValue);
          if (!mode || mode === "default") update();
          else if (mode === "fixed") {
            // 草稿先保持未选，必须由用户确认具体供应商和模型后才可保存。
            update({ mode, selection: { providerId: "", modelId: "" } });
          } else update({ mode });
        }}
      >
        <SelectTrigger
          size="lg"
          aria-label={label}
          data-testid={`${testIdPrefix}-strategy`}
          className="min-w-32 max-w-full text-ui-sm"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          {STRATEGIES.map((mode) => (
            <SelectItem key={mode} value={mode} disabled={mode === "fixed" && !choices.length}>
              {t(
                mode === "default"
                  ? inheritsRule
                    ? "inheritedRule"
                    : "original"
                  : mode === "fixed"
                    ? "specific"
                    : mode,
              )}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {rule ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-lg"
          data-testid={`${testIdPrefix}-clear`}
          aria-label={t("clearRule")}
          title={t("clearRule")}
          onClick={() => update(undefined)}
          className="shrink-0 text-foreground-subtle hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export function RuleLinkedDetails({
  rule,
  choices,
  update,
  testIdPrefix,
}: {
  rule?: ModelPlanRoleRule;
  choices: Choice[];
  update: (rule?: ModelPlanRoleRule) => void;
  testIdPrefix: string;
}) {
  const { intl } = useLCodeIntl();
  const t = usePlanLabels();
  const reasoningValues = useMemo(
    () => [
      ...new Set([
        ...choices.flatMap((choice) => choice.reasoningLevel),
        ...(rule?.mode === "parent" && rule.reasoningLevel ? [rule.reasoningLevel] : []),
      ]),
    ],
    [choices, rule],
  );

  if (rule?.mode !== "fixed" && rule?.mode !== "parent") return null;

  return (
    <div
      data-testid={`${testIdPrefix}-details`}
      className="min-w-0 rounded-lg border border-border/70 bg-surface/45 px-3 py-2.5"
    >
      {rule.mode === "parent" ? (
        <div className="flex min-w-0 flex-col gap-1 sm:max-w-64">
          <span className="text-ui-xs font-medium text-foreground-subtle">
            {t("reasoningLevel")}
          </span>
          <Select
            value={rule.reasoningLevel ?? FOLLOW_PARENT_LEVEL}
            onValueChange={(nextValue) =>
              update({
                mode: "parent",
                reasoningLevel: nextValue === FOLLOW_PARENT_LEVEL ? undefined : nextValue,
              })
            }
          >
            <SelectTrigger
              size="lg"
              aria-label={t("reasoningLevel")}
              data-testid={`${testIdPrefix}-reasoning`}
              className="w-full min-w-32 max-w-full text-ui-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={FOLLOW_PARENT_LEVEL}>{t("level")}</SelectItem>
              {reasoningValues.map((value) => (
                <SelectItem key={value} value={value}>
                  {formatPlanReasoningLabel(intl, value)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="space-y-3">
          <Tier
            compact
            tier="specific"
            testIdPrefix={`${testIdPrefix}-fixed`}
            choices={choices}
            value={rule.selection.modelId ? rule.selection : undefined}
            update={(selection) => selection && update({ ...rule, selection })}
          />
          <div className="text-ui-sm">{t("dedicated")}</div>
          <Tier
            compact
            tier="fallback"
            testIdPrefix={`${testIdPrefix}-backup`}
            choices={choices}
            value={rule.fallback}
            update={(fallback) => update({ ...rule, fallback })}
          />
        </div>
      )}
    </div>
  );
}
