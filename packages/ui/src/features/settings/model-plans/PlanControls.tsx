import { useMemo } from "react";
import { AlertTriangle, Brain, Scale, ShieldAlert, X, Zap } from "lucide-react";
import type { ModelPlanMutation, ModelPlanState, ModelSelection } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  ModelConfigSelect,
  type ModelSelectFooterAction,
} from "@/features/composer/ModelConfigSelect.js";
import { parseModelPickerValue } from "@/features/conversation/model/lcodeSessionProjection.js";
import { encodeCustomModelValue } from "@/features/settings/providers/model/lcodeCustomModelValue.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { MODEL_ITEM_NEVER_LOCKED } from "../plugins-mcp/subagentOptions.js";
import {
  buildPlanModelSelectGroups,
  findPlanChoice,
  formatPlanReasoningLabel,
  formatPlanSpeedLabel,
  validPlanChoice,
  type PlanChoice,
} from "./planModelHelpers.js";

export type Choice = PlanChoice;
export type PlanProps = {
  state: ModelPlanState;
  onChange: (change: ModelPlanMutation) => Promise<void>;
};

export const validChoice = validPlanChoice;

export function usePlanLabels() {
  const { intl } = useLCodeIntl();
  return (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: "settings.plans." + key }, values);
}

export function PlanTierIcon({ tier, className }: { tier: string; className?: string }) {
  const cls = cn("size-4 shrink-0", className);
  switch (tier) {
    case "fast":
      return <Zap className={cls} aria-hidden="true" />;
    case "balanced":
      return <Scale className={cls} aria-hidden="true" />;
    case "deep":
      return <Brain className={cls} aria-hidden="true" />;
    default:
      return <ShieldAlert className={cls} aria-hidden="true" />;
  }
}

export function Tier({
  tier,
  value,
  choices,
  update,
  compact = false,
  disabled = false,
  testIdPrefix,
}: {
  tier: string;
  value?: ModelSelection;
  choices: Choice[];
  update: (value?: ModelSelection) => void;
  compact?: boolean;
  disabled?: boolean;
  testIdPrefix?: string;
}) {
  const { intl } = useLCodeIntl();
  const t = usePlanLabels();
  const choice = value && findPlanChoice(choices, value);
  const modelGroups = useMemo(() => buildPlanModelSelectGroups(choices), [choices]);
  const normalizedValue = value ? encodeCustomModelValue(value.providerId, value.modelId) : "";
  const isMissingModel = Boolean(value && !choice);
  const triggerLabel = choice
    ? choice.displayName?.trim() || choice.label
    : value
      ? `${value.providerId} / ${value.modelId} · ${t("missing")}`
      : tier === "fallback"
        ? t("off")
        : t("choose");
  const footerActions = useMemo<ModelSelectFooterAction[] | undefined>(
    () =>
      tier === "fallback"
        ? [
            {
              key: "plan-tier-fallback-off",
              label: t("off"),
              selected: !value,
              onSelect: () => update(undefined),
            },
          ]
        : undefined,
    [t, tier, update, value],
  );

  const handleModelPick = (pickedValue: string) => {
    const parsed = parseModelPickerValue(pickedValue);
    const matched = choices.find(
      (item) =>
        item.selection.providerId === parsed.providerId &&
        item.selection.modelId === parsed.modelId,
    );
    if (matched) update(matched.selection);
  };

  const prefix = testIdPrefix ?? `plan-tier-${tier}`;
  const speedInvalid = Boolean(choice && value?.options?.speed && !choice.speed.length);
  const optionControls = (
    <div className="flex min-w-0 flex-wrap items-end gap-2.5">
      <div
        className={cn(
          "flex min-w-0 flex-col gap-1",
          compact ? "w-full sm:min-w-48 sm:flex-1" : "min-w-0 flex-1 basis-52",
        )}
      >
        <span className="text-ui-xs font-medium text-foreground-subtle">{t("model")}</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <ModelConfigSelect
              modelGroups={modelGroups}
              normalizedValue={normalizedValue}
              triggerLabel={triggerLabel}
              triggerTestId={`${prefix}-model`}
              showManageModelsAction={false}
              lockReasonMessage=""
              isItemLocked={MODEL_ITEM_NEVER_LOCKED}
              onValueChange={handleModelPick}
              footerActions={footerActions}
              contentSide="bottom"
              contentAlign={compact ? "start" : "start"}
              focusSelectorOnClose={null}
              labelVisibilityClassName="inline-flex min-w-0"
              triggerClassName={cn(
                "h-8 w-full min-w-36 max-w-full justify-between rounded-lg border bg-input px-2.5 py-1.5 text-ui-sm text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused",
                isMissingModel ? "border-warning/60 text-warning" : "border-input-border",
              )}
              triggerLabelClassName="inline-flex min-w-0 truncate text-left"
              disabled={disabled || choices.length === 0}
            />
          </div>
          {tier === "fallback" && value ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              disabled={disabled}
              aria-label={t("clearFallback")}
              title={t("clearFallback")}
              data-testid={`${prefix}-clear`}
              onClick={() => update(undefined)}
              className="shrink-0 text-foreground-subtle hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>

      {speedInvalid && choice ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={() => update(choice.selection)}
        >
          {t("resetOptions")}
        </Button>
      ) : null}

      {choice && value && choice.reasoningLevel.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs font-medium text-foreground-subtle">
            {t("reasoningLevel")}
          </span>
          <Select
            disabled={disabled}
            value={value.options?.reasoningLevel ?? ""}
            onValueChange={(nextLevel) =>
              update({ ...value, options: { ...value.options, reasoningLevel: nextLevel } })
            }
          >
            <SelectTrigger
              size="lg"
              aria-label={t("reasoningLevel")}
              data-testid={`${prefix}-reasoning`}
              className={cn(
                "min-w-28 max-w-full text-ui-sm",
                !choice.reasoningLevel.includes(value.options?.reasoningLevel ?? "") &&
                  "border-warning/60 text-warning",
              )}
            >
              <SelectValue placeholder={t("reasoningLevel")} />
            </SelectTrigger>
            <SelectContent position="popper">
              {!choice.reasoningLevel.includes(value.options?.reasoningLevel ?? "") &&
              value.options?.reasoningLevel ? (
                <SelectItem value={value.options.reasoningLevel} disabled>
                  {t("missing")}
                </SelectItem>
              ) : null}
              {choice.reasoningLevel.map((level) => (
                <SelectItem key={level} value={level}>
                  {formatPlanReasoningLabel(intl, level)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      {choice && value && choice.speed.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-ui-xs font-medium text-foreground-subtle">{t("speed")}</span>
          <Select
            disabled={disabled}
            value={value.options?.speed ?? ""}
            onValueChange={(nextSpeed) =>
              update({ ...value, options: { ...value.options, speed: nextSpeed } })
            }
          >
            <SelectTrigger
              size="lg"
              aria-label={t("speed")}
              data-testid={`${prefix}-speed`}
              className={cn(
                "min-w-24 max-w-full text-ui-sm",
                !choice.speed.includes(value.options?.speed ?? "") &&
                  "border-warning/60 text-warning",
              )}
            >
              <SelectValue placeholder={t("speed")} />
            </SelectTrigger>
            <SelectContent position="popper">
              {!choice.speed.includes(value.options?.speed ?? "") && value.options?.speed ? (
                <SelectItem value={value.options.speed} disabled>
                  {t("missing")}
                </SelectItem>
              ) : null}
              {choice.speed.map((speedValue) => (
                <SelectItem key={speedValue} value={speedValue}>
                  {formatPlanSpeedLabel(intl, speedValue)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  );

  if (compact) {
    return (
      <div className="min-w-0" data-testid={prefix}>
        {optionControls}
      </div>
    );
  }

  const descKey = `tier.${tier}.desc`;
  return (
    <div
      data-testid={prefix}
      className="grid min-w-0 grid-cols-1 items-center gap-3 px-4 py-3 md:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span
          aria-hidden="true"
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border/80 bg-surface text-foreground-subtle"
        >
          <PlanTierIcon tier={tier} className="size-3.5" />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-ui-base font-medium text-foreground">{t(tier)}</span>
            {isMissingModel ? (
              <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
            ) : null}
          </div>
          <p className="mt-0.5 text-ui-xs leading-4 text-foreground-subtle">{t(descKey)}</p>
        </div>
      </div>
      <div className="min-w-0">{optionControls}</div>
    </div>
  );
}
