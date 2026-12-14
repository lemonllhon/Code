import type { AgentSummary, SubAgentConfig } from "@lcode/shared";
import {
  findSpecialistRolePreset,
  isBuiltInSpecialistRoleName,
} from "@lcode/shared/specialist-role-presets";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { resolveRoleDisplayDescription } from "@/features/conversation/timeline/roleTeamPanelModel.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

function resolveRoleLabel(name: string, isZh: boolean): string {
  const preset = findSpecialistRolePreset(name);
  if (!preset) return name;
  return isZh ? preset.labelZh : preset.labelEn;
}

export function RoleExportDialog({
  open,
  onOpenChange,
  agents,
  selectedIds,
  onSelectedIdsChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: readonly AgentSummary[];
  selectedIds: readonly string[];
  onSelectedIdsChange: (next: string[]) => void;
  onConfirm: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const isZh = locale.toLowerCase().startsWith("zh");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({ id: "settings.subagents.roleTeam.exportDialogTitle" })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "settings.subagents.roleTeam.exportDialogDescription" })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[60dvh] space-y-1.5 overflow-y-auto py-3">
          {agents.map((agent) => {
            const checked = selectedIds.includes(agent.id);
            const isReadOnly =
              Boolean(agent.disallowedTools?.includes("Edit")) &&
              Boolean(agent.disallowedTools?.includes("Write"));
            return (
              <label
                key={agent.id}
                className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-surface/40 px-3 py-2 transition-colors hover:bg-hover"
              >
                <Checkbox
                  checked={checked}
                  className="mt-0.5"
                  onCheckedChange={(next) => {
                    onSelectedIdsChange(
                      next
                        ? selectedIds.includes(agent.id)
                          ? [...selectedIds]
                          : [...selectedIds, agent.id]
                        : selectedIds.filter((item) => item !== agent.id),
                    );
                  }}
                />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        SUBAGENT_COLOR_CLASS[agent.color ?? "blue"],
                      )}
                    />
                    <span className="text-ui-base font-medium text-foreground">
                      {resolveRoleLabel(agent.name, isZh)}
                    </span>
                    <span className="font-mono text-ui-xs text-foreground-subtlest">
                      {agent.name}
                    </span>
                    {isReadOnly ? (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                        {intl.formatMessage({ id: "settings.subagents.roleTeam.readOnlyBadge" })}
                      </span>
                    ) : null}
                    <span className="ml-auto rounded bg-selected px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                      {intl.formatMessage({
                        id:
                          agent.source === "built-in"
                            ? "settings.subagents.tab.builtIn"
                            : "settings.subagents.tab.custom",
                      })}
                    </span>
                  </div>
                  <p className="text-ui-sm text-foreground-subtle">
                    {resolveRoleDisplayDescription(agent, locale)}
                  </p>
                </div>
              </label>
            );
          })}
        </DialogBody>
        <DialogFooter className="sm:items-center sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onSelectedIdsChange(agents.map((agent) => agent.id))}
          >
            {intl.formatMessage({ id: "settings.subagents.roleTeam.selectAll" })}
          </Button>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button type="button" size="sm" disabled={selectedIds.length === 0} onClick={onConfirm}>
              {intl.formatMessage(
                { id: "settings.subagents.roleTeam.exportSelected" },
                { count: String(selectedIds.length) },
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RoleImportDialog({
  open,
  onOpenChange,
  roles,
  selectedNames,
  existingCustomNames,
  overwriteExisting,
  importing,
  onSelectedNamesChange,
  onOverwriteChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: readonly SubAgentConfig[];
  selectedNames: readonly string[];
  existingCustomNames: ReadonlySet<string>;
  overwriteExisting: boolean;
  importing: boolean;
  onSelectedNamesChange: (next: string[]) => void;
  onOverwriteChange: (overwrite: boolean) => void;
  onConfirm: () => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const isZh = locale.toLowerCase().startsWith("zh");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && importing) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({ id: "settings.subagents.roleTeam.importDialogTitle" })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "settings.subagents.roleTeam.importDialogDescription" })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="max-h-[60dvh] space-y-2 overflow-y-auto py-3">
          <div className="space-y-1.5">
            {roles.map((role) => {
              const checked = selectedNames.includes(role.name);
              const exists = existingCustomNames.has(role.name.toLowerCase());
              return (
                <label
                  key={role.name}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-surface/40 px-3 py-2 transition-colors hover:bg-hover"
                >
                  <Checkbox
                    checked={checked}
                    className="mt-0.5"
                    onCheckedChange={(next) => {
                      onSelectedNamesChange(
                        next
                          ? selectedNames.includes(role.name)
                            ? [...selectedNames]
                            : [...selectedNames, role.name]
                          : selectedNames.filter((item) => item !== role.name),
                      );
                    }}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          SUBAGENT_COLOR_CLASS[role.color ?? "blue"],
                        )}
                      />
                      <span className="text-ui-base font-medium text-foreground">
                        {resolveRoleLabel(role.name, isZh)}
                      </span>
                      <span className="font-mono text-ui-xs text-foreground-subtlest">
                        {role.name}
                      </span>
                      {exists ? (
                        <span className="ml-auto rounded bg-selected px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: "settings.subagents.roleTeam.alreadyInstalled",
                          })}
                        </span>
                      ) : isBuiltInSpecialistRoleName(role.name) ? (
                        <span className="ml-auto rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle ring-1 ring-border">
                          {intl.formatMessage({
                            id: "settings.subagents.roleTeam.willOverrideBuiltIn",
                          })}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-ui-sm text-foreground-subtle">{role.description}</p>
                  </div>
                </label>
              );
            })}
          </div>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-border/60 bg-surface/30 px-3 py-2 text-ui-sm text-foreground">
            <Checkbox
              checked={overwriteExisting}
              onCheckedChange={(next) => onOverwriteChange(Boolean(next))}
            />
            <span>
              {intl.formatMessage({ id: "settings.subagents.roleTeam.importOverwriteExisting" })}
            </span>
          </label>
        </DialogBody>
        <DialogFooter className="sm:items-center sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={importing}
            onClick={() => onSelectedNamesChange(roles.map((role) => role.name))}
          >
            {intl.formatMessage({ id: "settings.subagents.roleTeam.selectAll" })}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={importing}
              onClick={() => onOpenChange(false)}
            >
              {intl.formatMessage({ id: "common.cancel" })}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={selectedNames.length === 0 || importing}
              onClick={onConfirm}
            >
              {intl.formatMessage(
                { id: "settings.subagents.roleTeam.importSelected" },
                { count: String(selectedNames.length) },
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
