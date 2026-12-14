import { useCallback, useEffect, useMemo, useState } from "react";
import { DownloadIcon, SparklesIcon, UsersIcon } from "lucide-react";
import type { AgentSummary, CodexAgentsDetectResult } from "@lcode/shared";
import { SPECIALIST_ROLE_PRESETS } from "@lcode/shared/specialist-role-presets";
import type { ISubagentsService } from "@lcode/services";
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
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { SUBAGENT_COLOR_CLASS } from "@/features/tool-calls/model/subagentColors.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export interface RoleTeamToolbarProps {
  activeScope: "user" | "workspace";
  workspacePath?: string;
  userScopeAvailable: boolean;
  agents: readonly AgentSummary[];
  autoRoleDelegation: boolean;
  subagentsService: ISubagentsService;
  onChanged: () => Promise<void>;
}

export function RoleTeamToolbar({
  activeScope,
  workspacePath,
  userScopeAvailable,
  agents,
  autoRoleDelegation,
  subagentsService,
  onChanged,
}: RoleTeamToolbarProps) {
  const { intl, locale } = useLCodeIntl();
  const [togglingDelegation, setTogglingDelegation] = useState(false);
  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [installingPresets, setInstallingPresets] = useState(false);
  const [importingCodex, setImportingCodex] = useState(false);
  const [codexDetected, setCodexDetected] = useState<CodexAgentsDetectResult | null>(null);

  const existingNames = useMemo(() => {
    const names = new Set<string>();
    for (const agent of agents) {
      if (agent.source === "built-in") continue;
      if (activeScope === "workspace" ? agent.scope === "workspace" : agent.scope === "user") {
        names.add(agent.name.trim().toLowerCase());
      }
    }
    return names;
  }, [activeScope, agents]);

  const [selectedPresetNames, setSelectedPresetNames] = useState<string[]>([]);

  useEffect(() => {
    if (activeScope !== "user" || !userScopeAvailable) {
      setCodexDetected(null);
      return;
    }
    let active = true;
    void subagentsService
      .detectCodexAgents()
      .then((result) => {
        if (active) setCodexDetected(result);
      })
      .catch(() => {
        if (active) setCodexDetected(null);
      });
    return () => {
      active = false;
    };
  }, [activeScope, agents.length, subagentsService, userScopeAvailable]);

  const openPresetDialog = useCallback(() => {
    const missing = SPECIALIST_ROLE_PRESETS.filter(
      (preset) => !existingNames.has(preset.name.toLowerCase()),
    ).map((preset) => preset.name);
    setSelectedPresetNames(
      missing.length > 0 ? missing : SPECIALIST_ROLE_PRESETS.map((preset) => preset.name),
    );
    setPresetDialogOpen(true);
  }, [existingNames]);

  const handleToggleAutoDelegation = useCallback(
    async (checked: boolean) => {
      setTogglingDelegation(true);
      try {
        await subagentsService.setAutoRoleDelegation({ enabled: checked });
        await onChanged();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTogglingDelegation(false);
      }
    },
    [onChanged, subagentsService],
  );

  const handleInstallPresets = useCallback(async () => {
    if (selectedPresetNames.length === 0) return;
    setInstallingPresets(true);
    try {
      const result = await subagentsService.installRolePresets({
        presetNames: selectedPresetNames,
        scope: activeScope,
        workspacePath: activeScope === "workspace" ? workspacePath : undefined,
        overwrite: false,
      });
      setPresetDialogOpen(false);
      await onChanged();
      if (result.installed.length > 0) {
        toast(
          intl.formatMessage(
            { id: "settings.subagents.roleTeam.presetsInstalled" },
            {
              installed: String(result.installed.length),
              skipped: String(result.skipped.length),
            },
          ),
        );
      } else {
        toast(intl.formatMessage({ id: "settings.subagents.roleTeam.presetsAllExist" }));
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error));
    } finally {
      setInstallingPresets(false);
    }
  }, [activeScope, intl, onChanged, selectedPresetNames, subagentsService, workspacePath]);

  const handleImportCodex = useCallback(async () => {
    setImportingCodex(true);
    try {
      const detected = await subagentsService.detectCodexAgents();
      setCodexDetected(detected);
      if (!detected.found || detected.agents.length === 0) {
        toast(intl.formatMessage({ id: "settings.subagents.roleTeam.codexNotFound" }));
        return;
      }
      const result = await subagentsService.importCodexAgents({ overwrite: false });
      await onChanged();
      if (result.imported.length > 0) {
        toast(
          intl.formatMessage(
            { id: "settings.subagents.roleTeam.codexImported" },
            {
              imported: String(result.imported.length),
              skipped: String(result.skipped.length),
            },
          ),
        );
      } else {
        toast(intl.formatMessage({ id: "settings.subagents.roleTeam.codexAllExist" }));
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error));
    } finally {
      setImportingCodex(false);
    }
  }, [intl, onChanged, subagentsService]);

  const canInstallToCurrentScope =
    activeScope === "workspace" ? Boolean(workspacePath) : userScopeAvailable;
  const canImportCodex = activeScope === "user" && userScopeAvailable;
  const isZh = locale.toLowerCase().startsWith("zh");

  return (
    <>
      <section
        className="overflow-hidden rounded-xl border border-card-border bg-card"
        data-testid="subagents-role-team-toolbar"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <UsersIcon className="mt-0.5 size-4 shrink-0 text-foreground-subtle" aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <div className="text-ui-base font-medium text-foreground">
                {intl.formatMessage({ id: "settings.subagents.roleTeam.title" })}
              </div>
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage({ id: "settings.subagents.roleTeam.description" })}
              </p>
            </div>
          </div>
          <Switch
            aria-label={intl.formatMessage({
              id: "settings.subagents.roleTeam.autoDelegationToggle",
            })}
            checked={autoRoleDelegation}
            disabled={togglingDelegation}
            data-testid="settings-auto-role-delegation-switch"
            onCheckedChange={(checked) => void handleToggleAutoDelegation(checked)}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-surface/40 px-4 py-2.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canInstallToCurrentScope || installingPresets}
            data-testid="settings-install-role-presets"
            onClick={openPresetDialog}
          >
            <SparklesIcon className="size-3.5" aria-hidden />
            <span>
              {intl.formatMessage({
                id: installingPresets
                  ? "settings.subagents.roleTeam.installingPresets"
                  : "settings.subagents.roleTeam.installPresets",
              })}
            </span>
          </Button>

          {canImportCodex ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={importingCodex}
              data-testid="settings-import-codex-roles"
              onClick={() => void handleImportCodex()}
            >
              <DownloadIcon className="size-3.5" aria-hidden />
              <span>
                {intl.formatMessage({
                  id: importingCodex
                    ? "settings.subagents.roleTeam.importingCodex"
                    : "settings.subagents.roleTeam.importCodex",
                })}
              </span>
              {codexDetected && codexDetected.agents.length > 0 ? (
                <span className="rounded-md bg-selected px-1.5 py-0.5 text-ui-xs tabular-nums text-foreground">
                  {codexDetected.agents.length}
                </span>
              ) : null}
            </Button>
          ) : null}
        </div>
      </section>

      <Dialog open={presetDialogOpen} onOpenChange={setPresetDialogOpen}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {intl.formatMessage({ id: "settings.subagents.roleTeam.presetsDialogTitle" })}
            </DialogTitle>
            <DialogDescription>
              {intl.formatMessage({ id: "settings.subagents.roleTeam.presetsDialogDescription" })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="max-h-[60dvh] space-y-1.5 overflow-y-auto py-3">
            {SPECIALIST_ROLE_PRESETS.map((preset) => {
              const installed = existingNames.has(preset.name.toLowerCase());
              const checked = selectedPresetNames.includes(preset.name);
              return (
                <label
                  key={preset.name}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/70 bg-surface/40 px-3 py-2 transition-colors hover:bg-hover"
                >
                  <Checkbox
                    checked={checked}
                    className="mt-0.5"
                    onCheckedChange={(next) => {
                      setSelectedPresetNames((current) =>
                        next
                          ? current.includes(preset.name)
                            ? current
                            : [...current, preset.name]
                          : current.filter((item) => item !== preset.name),
                      );
                    }}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          SUBAGENT_COLOR_CLASS[preset.color],
                        )}
                      />
                      <span className="text-ui-base font-medium text-foreground">
                        {isZh ? preset.labelZh : preset.labelEn}
                      </span>
                      <span className="font-mono text-ui-xs text-foreground-subtlest">
                        {preset.name}
                      </span>
                      {preset.readOnly ? (
                        <span className="rounded bg-surface px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: "settings.subagents.roleTeam.readOnlyBadge",
                          })}
                        </span>
                      ) : null}
                      {installed ? (
                        <span className="ml-auto rounded bg-selected px-1.5 py-0.5 text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({
                            id: "settings.subagents.roleTeam.alreadyInstalled",
                          })}
                        </span>
                      ) : null}
                    </div>
                    <p className="text-ui-sm text-foreground-subtle">{preset.description}</p>
                  </div>
                </label>
              );
            })}
          </DialogBody>
          <DialogFooter className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setSelectedPresetNames(SPECIALIST_ROLE_PRESETS.map((preset) => preset.name))
              }
            >
              {intl.formatMessage({ id: "settings.subagents.roleTeam.selectAll" })}
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPresetDialogOpen(false)}
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={selectedPresetNames.length === 0 || installingPresets}
                onClick={() => void handleInstallPresets()}
              >
                {intl.formatMessage(
                  { id: "settings.subagents.roleTeam.installSelected" },
                  { count: String(selectedPresetNames.length) },
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
