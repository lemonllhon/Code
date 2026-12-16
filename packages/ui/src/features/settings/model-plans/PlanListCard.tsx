import { Copy, Folder, Pencil, Trash2, X } from "lucide-react";
import type { ModelPlan, ModelPlanMutation } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  SettingsStatusBadge,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { PlanTierIcon, usePlanLabels, type Choice } from "./PlanControls.js";
import { formatPlanSelectionDisplay, formatWorkspaceLabel } from "./planModelHelpers.js";

const TIERS = ["fast", "balanced", "deep", "fallback"] as const;

export function PlanListCard({
  plan,
  choices,
  usedProjects,
  isDefault,
  isCurrentForContext,
  isProjectContext,
  deleting,
  projectLabels,
  onCopy,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onChange,
}: {
  plan: ModelPlan;
  choices: Choice[];
  usedProjects: string[];
  isDefault: boolean;
  isCurrentForContext: boolean;
  isProjectContext: boolean;
  deleting: boolean;
  projectLabels?: ReadonlyMap<string, string>;
  onCopy: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onChange: (action: ModelPlanMutation) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const t = usePlanLabels();
  const locked = isDefault || usedProjects.length > 0;
  const ruleCount = Object.keys(plan.roleRules ?? {}).length;

  return (
    <SettingsSurfaceCard
      testId={`model-plan-card-${plan.id}`}
      title={plan.name}
      badge={
        <>
          {isDefault ? (
            <SettingsStatusBadge tone="brand">{t("defaultBadge")}</SettingsStatusBadge>
          ) : null}
          {isCurrentForContext && (!isDefault || isProjectContext) ? (
            <SettingsStatusBadge tone="success">{t("current")}</SettingsStatusBadge>
          ) : null}
          <SettingsStatusBadge tone="neutral">{t(`${plan.preference}Title`)}</SettingsStatusBadge>
          {ruleCount > 0 ? (
            <SettingsStatusBadge tone="neutral">
              {t("rulesCount", { count: ruleCount })}
            </SettingsStatusBadge>
          ) : null}
        </>
      }
      action={
        deleting ? (
          <>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => void onChange({ type: "delete", id: plan.id })}
            >
              {t("confirm")}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onCancelDelete}>
              {t("cancel")}
            </Button>
          </>
        ) : (
          <>
            <Button type="button" variant="outline" size="sm" onClick={onCopy}>
              <Copy className="size-3.5" aria-hidden="true" />
              <span>{t("copy")}</span>
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={onEdit}>
              <Pencil className="size-3.5" aria-hidden="true" />
              <span>{t("edit")}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={locked}
              onClick={onRequestDelete}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span>{t("delete")}</span>
            </Button>
          </>
        )
      }
      footer={
        locked ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-ui-xs text-foreground-subtle">{t("used")}</span>
            {isDefault ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-brand/30 bg-brand/8 px-2 py-0.5 text-ui-xs text-foreground">
                <span>{t("usedByDefault")}</span>
                <button
                  type="button"
                  data-testid={`unbind-default-${plan.id}`}
                  onClick={() => void onChange({ type: "default", id: undefined })}
                  className="ml-0.5 inline-flex items-center gap-0.5 rounded-sm px-1 text-ui-xs font-medium text-brand hover:bg-hover"
                >
                  <X className="size-3" aria-hidden="true" />
                  <span>{t("unbindDefault")}</span>
                </button>
              </span>
            ) : null}
            {usedProjects.map((projectPath) => (
              <span
                key={projectPath}
                title={projectPath}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs text-foreground"
              >
                <Folder className="size-3 shrink-0 text-foreground-subtle" aria-hidden="true" />
                <span className="truncate">{formatWorkspaceLabel(projectPath, projectLabels)}</span>
                <button
                  type="button"
                  data-testid={`unbind-project-${plan.id}-${projectPath}`}
                  onClick={() =>
                    void onChange({
                      type: "project",
                      workspacePath: projectPath,
                      id: undefined,
                    })
                  }
                  className="ml-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1 text-ui-xs text-foreground-subtle hover:bg-hover hover:text-foreground"
                >
                  <X className="size-3" aria-hidden="true" />
                  <span>{t("unbindProject")}</span>
                </button>
              </span>
            ))}
          </div>
        ) : undefined
      }
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {TIERS.map((tier) => {
          const selection = plan[tier];
          const info = selection ? formatPlanSelectionDisplay(selection, choices, intl) : undefined;
          return (
            <div
              key={tier}
              className={cn(
                "min-w-0 rounded-lg border px-3 py-2.5",
                info && !info.available
                  ? "border-warning/50 bg-warning/8"
                  : "border-border/80 bg-surface/45",
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex items-center gap-1.5 text-ui-xs font-medium text-foreground-subtle">
                  <PlanTierIcon tier={tier} className="size-3.5" />
                  <span>{t(tier)}</span>
                </span>
                {info && !info.available ? (
                  <SettingsStatusBadge tone="warning">{t("missing")}</SettingsStatusBadge>
                ) : null}
              </div>
              {info ? (
                <>
                  <div
                    className="mt-1 truncate text-ui-sm font-medium text-foreground"
                    title={`${info.providerLabel} / ${info.modelLabel}`}
                  >
                    {info.modelLabel}
                  </div>
                  <div className="mt-0.5 truncate text-ui-xs text-foreground-subtle">
                    {[info.providerLabel, info.reasoningLabel, info.speedLabel]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </>
              ) : (
                <div className="mt-1 text-ui-sm text-foreground-subtlest">{t("off")}</div>
              )}
            </div>
          );
        })}
      </div>
    </SettingsSurfaceCard>
  );
}
