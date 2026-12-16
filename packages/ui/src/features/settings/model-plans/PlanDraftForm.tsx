import { Check, Layers } from "lucide-react";
import type { AgentSummary, ModelPlan, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  SettingsNotice,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { SettingsSegmentedTabs } from "@/features/settings/shell/SettingsSegmentedTabs.js";
import { cn } from "@/shared/lib/utils.js";
import { Tier, usePlanLabels, type Choice } from "./PlanControls.js";
import { PlanRoles } from "./PlanRoles.js";

const PREFERENCES = ["economy", "balanced", "quality"] as const;
const TIERS = ["fast", "balanced", "deep", "fallback"] as const;

export type PlanEditorTab = "basics" | "roles";
export type PlanDraftMode = "create" | "edit" | "copy";

export function PlanDraftForm({
  draft,
  draftMode,
  editorTab,
  duplicate,
  invalid,
  choices,
  agents,
  teams,
  onTabChange,
  onDraftChange,
  onSave,
  onCancel,
}: {
  draft: Partial<ModelPlan>;
  draftMode: PlanDraftMode;
  editorTab: PlanEditorTab;
  duplicate: boolean;
  invalid: boolean;
  choices: Choice[];
  agents: AgentSummary[];
  teams: RoleTeam[];
  onTabChange: (tab: PlanEditorTab) => void;
  onDraftChange: (draft: Partial<ModelPlan>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = usePlanLabels();
  const draftRuleCount = Object.keys(draft.roleRules ?? {}).length;
  const editorTitle =
    draftMode === "edit"
      ? t("editTitle")
      : draftMode === "copy"
        ? t("copyTitle")
        : t("createTitle");

  return (
    <SettingsSurfaceCard
      icon={<Layers />}
      title={editorTitle}
      description={t("hint")}
      testId="model-plan-editor"
      action={
        <>
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!draft.name?.trim() || duplicate || invalid}
            onClick={onSave}
          >
            {t("save")}
          </Button>
        </>
      }
      contentClassName="space-y-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SettingsSegmentedTabs
          variant="bar"
          value={editorTab}
          onValueChange={onTabChange}
          ariaLabel={editorTitle}
          items={[
            {
              value: "basics",
              label: t("tab.basics"),
              testId: "plan-editor-tab-basics",
            },
            {
              value: "roles",
              label: t("tab.roles"),
              count: draftRuleCount,
              testId: "plan-editor-tab-roles",
            },
          ]}
        />
      </div>

      {invalid ? (
        <SettingsNotice tone="warning" surface="inset" role="status">
          {t("invalidHint")}
        </SettingsNotice>
      ) : null}

      {editorTab === "basics" ? (
        <div className="space-y-5" data-testid="plan-editor-panel-basics">
          <div className="space-y-1.5">
            <label
              htmlFor="model-plan-name-input"
              className="block text-ui-base font-medium text-foreground"
            >
              {t("name")}
            </label>
            <Input
              id="model-plan-name-input"
              size="lg"
              maxLength={80}
              aria-label={t("name")}
              placeholder={t("namePlaceholder")}
              value={draft.name ?? ""}
              onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
            />
            {duplicate ? (
              <p role="alert" className="text-ui-sm text-destructive">
                {t("duplicate")}
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <div className="text-ui-base font-medium text-foreground">{t("preference")}</div>
            <div
              role="radiogroup"
              aria-label={t("preference")}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
            >
              {PREFERENCES.map((mode) => {
                const checked = draft.preference === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    data-testid={`plan-preference-${mode}`}
                    onClick={() => onDraftChange({ ...draft, preference: mode })}
                    className={cn(
                      "flex min-w-0 flex-col items-start gap-1 rounded-lg border px-3.5 py-3 text-left transition-colors",
                      checked
                        ? "border-brand/50 bg-selected text-foreground"
                        : "border-border bg-surface/40 text-foreground-subtle hover:bg-hover hover:text-foreground",
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="text-ui-base font-medium text-foreground">
                        {t(`${mode}Title`)}
                      </span>
                      {checked ? (
                        <Check className="size-4 shrink-0 text-brand" aria-hidden="true" />
                      ) : null}
                    </span>
                    <span className="text-ui-xs leading-4 text-foreground-subtle">
                      {t(`${mode}Desc`)}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-ui-xs text-foreground-subtle">{t("minimum")}</p>
          </div>

          <div className="space-y-2">
            <div className="text-ui-base font-medium text-foreground">{t("tiersTitle")}</div>
            <div className="overflow-hidden rounded-lg border border-border/80 bg-surface/25 divide-y divide-border/70">
              {TIERS.map((tier) => (
                <Tier
                  key={tier}
                  tier={tier}
                  value={draft[tier]}
                  choices={choices}
                  update={(value) => onDraftChange({ ...draft, [tier]: value })}
                />
              ))}
            </div>
            <p className="text-ui-xs text-foreground-subtle">{t("fallbackHint")}</p>
          </div>
        </div>
      ) : (
        <div data-testid="plan-editor-panel-roles">
          <PlanRoles
            agents={agents}
            teams={teams}
            choices={choices}
            tiers={{ fast: draft.fast, balanced: draft.balanced, deep: draft.deep }}
            rules={draft.roleRules ?? {}}
            onChange={(roleRules) => onDraftChange({ ...draft, roleRules })}
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-4">
        <Button type="button" variant="outline" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button
          type="button"
          disabled={!draft.name?.trim() || duplicate || invalid}
          onClick={onSave}
        >
          {t("save")}
        </Button>
      </div>
    </SettingsSurfaceCard>
  );
}
