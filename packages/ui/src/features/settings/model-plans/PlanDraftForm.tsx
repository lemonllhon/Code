import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog.js";
import type { AgentSummary, ModelPlan, RoleTeam } from "@lcode/shared";
import { Checkbox } from "@/components/ui/checkbox.js";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { Tier, usePlanLabels, type Choice } from "./PlanControls.js";
import { PlanRoles } from "./PlanRoles.js";

export type PlanDraftMode = "create" | "edit" | "copy";

export function PlanDraftForm({
  draft,
  draftMode,
  binding,
  busy,
  error,
  conflict,
  usage,
  onPrivateCopy,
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
  binding: boolean;
  busy: boolean;
  error: boolean;
  conflict: boolean;
  usage: number;
  onPrivateCopy?: () => void;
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogContent
        className="flex flex-col overflow-hidden lg:max-w-4xl"
        data-testid="model-plan-editor"
        showCloseButton={!busy}
      >
        <DialogHeader className="pr-8">
          <DialogTitle>{editorTitle}</DialogTitle>
          <DialogDescription>{t("hint")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <fieldset disabled={busy} className="min-w-0 space-y-5">
            {usage > 0 && (
              <SettingsNotice tone="info">{t("impact", { count: usage })}</SettingsNotice>
            )}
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
                      fallbackForFixed: defaultModel ? draft.fallbackForFixed : undefined,
                    })
                  }
                />
                {draft.defaultModel ? (
                  <>
                    <Tier
                      tier="fallback"
                      value={draft.fallback}
                      choices={choices}
                      update={(fallback) =>
                        onDraftChange({
                          ...draft,
                          fallback,
                          fallbackForFixed: fallback ? draft.fallbackForFixed : undefined,
                        })
                      }
                    />
                    <label className="flex items-center gap-2 px-4 py-3 text-ui-sm">
                      <Checkbox
                        data-testid="plan-fallback-fixed"
                        checked={draft.fallbackForFixed ?? false}
                        disabled={!draft.fallback}
                        onCheckedChange={(value) =>
                          onDraftChange({ ...draft, fallbackForFixed: value === true })
                        }
                      />
                      {t("extendFallback")}
                    </label>
                  </>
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
          </fieldset>
        </DialogBody>
        {error && (
          <SettingsNotice tone="destructive" role="alert">
            {t(conflict ? "conflict" : "error")}
          </SettingsNotice>
        )}
        <DialogFooter>
          {onPrivateCopy && (
            <Button
              type="button"
              data-testid="plan-copy-bind"
              disabled={busy}
              variant="outline"
              onClick={onPrivateCopy}
            >
              {t("privateCopy")}
            </Button>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button
            type="button"
            disabled={busy || !draft.name?.trim() || duplicate || invalid}
            onClick={onSave}
          >
            {t(binding ? "saveBind" : "save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
