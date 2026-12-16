import { Layers } from "lucide-react";
import type { AgentSummary, ModelPlan, RoleTeam } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  SettingsNotice,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { Tier, usePlanLabels, type Choice } from "./PlanControls.js";
import { PlanRoles } from "./PlanRoles.js";

export type PlanDraftMode = "create" | "edit" | "copy";

export function PlanDraftForm({
  draft,
  draftMode,
  duplicate,
  invalid,
  choices,
  agents,
  teams,
  onDraftChange,
  onSave,
  onCancel,
}: {
  draft: Partial<ModelPlan>;
  draftMode: PlanDraftMode;
  duplicate: boolean;
  invalid: boolean;
  choices: Choice[];
  agents: AgentSummary[];
  teams: RoleTeam[];
  onDraftChange: (draft: Partial<ModelPlan>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = usePlanLabels();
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
      {invalid ? (
        <SettingsNotice tone="warning" surface="inset" role="status">
          {t("invalidHint")}
        </SettingsNotice>
      ) : null}

      <div className="space-y-5">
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

        <div className="overflow-hidden rounded-lg border border-border/80 bg-surface/25 divide-y divide-border/70">
          <Tier
            tier="defaultModel"
            value={draft.defaultModel}
            choices={choices}
            update={(defaultModel) =>
              onDraftChange({
                ...draft,
                defaultModel,
                fallback: defaultModel ? draft.fallback : undefined,
              })
            }
          />
          {draft.defaultModel ? (
            <Tier
              tier="fallback"
              value={draft.fallback}
              choices={choices}
              update={(fallback) => onDraftChange({ ...draft, fallback })}
            />
          ) : null}
        </div>
      </div>
      <PlanRoles
        agents={agents}
        teams={teams}
        choices={choices}
        rules={draft.roleRules ?? {}}
        onChange={(roleRules) => onDraftChange({ ...draft, roleRules })}
      />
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
