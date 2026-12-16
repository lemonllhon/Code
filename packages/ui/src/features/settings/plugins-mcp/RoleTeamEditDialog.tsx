import type { AgentSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export interface RoleTeamDraft {
  exclusive?: boolean;
  id?: string;
  name: string;
  roles: string[];
}

export function RoleTeamEditDialog({
  draft,
  members,
  available,
  busy,
  error,
  label,
  onToggleRole,
  onExclusiveChange,
  onNameChange,
  onSave,
  onClose,
}: {
  draft?: RoleTeamDraft;
  members: string[];
  available: ReadonlyMap<string, AgentSummary>;
  busy: boolean;
  error: string;
  label: (name: string) => string;
  onToggleRole: (name: string) => void;
  onExclusiveChange: (value: boolean) => void;
  onNameChange: (name: string) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: "settings.teams." + key }, values);

  return (
    <Dialog
      open={Boolean(draft)}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="flex max-h-[85dvh] max-w-xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>{draft?.id ? t("editTitle") : t("createTitle")}</DialogTitle>
        </DialogHeader>
        {draft ? (
          <>
            <DialogBody className="min-h-0 flex-1 space-y-4 overflow-y-auto pt-1">
              <label className="flex items-start gap-2 text-ui-sm">
                <Checkbox
                  data-testid="team-exclusive"
                  checked={!!draft.exclusive}
                  onCheckedChange={(value) => onExclusiveChange(value === true)}
                />
                <span>
                  {t("exclusive")}
                  <span className="block text-ui-xs text-foreground-subtle">
                    {t("isolationHint")}
                  </span>
                </span>
              </label>
              <div className="space-y-1.5">
                <label
                  htmlFor="role-team-name-input"
                  className="block text-ui-base font-medium text-foreground"
                >
                  {t("name")}
                </label>
                <Input
                  id="role-team-name-input"
                  size="lg"
                  aria-label={t("name")}
                  placeholder={t("namePlaceholder")}
                  value={draft.name}
                  onChange={(event) => onNameChange(event.target.value)}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui-base font-medium text-foreground">
                    {t("membersLabel")}
                  </span>
                  <SettingsStatusBadge tone="neutral">
                    {t("memberCount", { count: draft.roles.length })}
                  </SettingsStatusBadge>
                </div>
                <div className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-surface/35 p-2.5 sm:grid-cols-2">
                  {members.map((name) => {
                    const agent = available.get(name);
                    const checked = draft.roles.includes(name);
                    return (
                      <label
                        key={name}
                        className={cn(
                          "flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 transition-colors",
                          checked
                            ? "border-brand/40 bg-selected text-foreground"
                            : "border-transparent hover:bg-hover",
                        )}
                      >
                        <Checkbox checked={checked} onCheckedChange={() => onToggleRole(name)} />
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            agent?.color
                              ? SUBAGENT_COLOR_CLASS[agent.color]
                              : "bg-foreground-subtlest",
                          )}
                        />
                        <span className="min-w-0 truncate text-ui-sm text-foreground">
                          {label(name)}
                          {!agent?.enabled ? t("inactive") : ""}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {error ? (
                <SettingsNotice tone="destructive" surface="inset" role="alert">
                  {error}
                </SettingsNotice>
              ) : null}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                disabled={busy || !draft.name.trim() || !draft.roles.length}
                onClick={onSave}
              >
                {t("save")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
