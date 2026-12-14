import { useCallback, useMemo, useRef, useState, type ChangeEvent } from "react";
import { DownloadIcon, UploadIcon, UsersIcon } from "lucide-react";
import type { AgentSummary, SubAgentConfig } from "@lcode/shared";
import { isCoreBuiltInSubagentName } from "@lcode/shared/specialist-role-presets";
import type { ISubagentsService } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  MAX_ROLE_IMPORT_FILE_BYTES,
  parseImportedRoleFile,
  serializeLCodeRoleBundle,
} from "./roleExportImportCodec.js";
import { RoleExportDialog, RoleImportDialog } from "./RoleTransferDialogs.js";

export interface RoleTeamToolbarProps {
  activeScope: "user" | "workspace";
  workspacePath?: string;
  userScopeAvailable: boolean;
  agents: readonly AgentSummary[];
  autoRoleDelegation: boolean;
  subagentsService: ISubagentsService;
  onChanged: (reason?: "delegation" | "roles") => Promise<void>;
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
  const { intl } = useLCodeIntl();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [togglingDelegation, setTogglingDelegation] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [selectedExportIds, setSelectedExportIds] = useState<string[]>([]);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [pendingImportRoles, setPendingImportRoles] = useState<SubAgentConfig[]>([]);
  const [selectedImportNames, setSelectedImportNames] = useState<string[]>([]);
  const [overwriteOnImport, setOverwriteOnImport] = useState(false);
  const [importing, setImporting] = useState(false);

  /** 可导出的 LCode 角色：当前作用域下已安装的自定义角色与内置 10 个专业角色（排除通用核心内置）。 */
  const exportableAgents = useMemo(() => {
    return agents.filter((agent) => {
      if (isCoreBuiltInSubagentName(agent.name)) return false;
      if (agent.source === "plugin") return false;
      if (activeScope === "workspace") return agent.scope === "workspace";
      return agent.scope === "user" || agent.scope === "built-in";
    });
  }, [activeScope, agents]);

  const existingCustomNames = useMemo(() => {
    const names = new Set<string>();
    for (const agent of agents) {
      if (agent.source === "built-in" || agent.source === "plugin") continue;
      if (activeScope === "workspace" ? agent.scope === "workspace" : agent.scope === "user") {
        names.add(agent.name.trim().toLowerCase());
      }
    }
    return names;
  }, [activeScope, agents]);

  const canImportToCurrentScope =
    activeScope === "workspace" ? Boolean(workspacePath) : userScopeAvailable;

  const handleToggleAutoDelegation = useCallback(
    async (checked: boolean) => {
      setTogglingDelegation(true);
      try {
        await subagentsService.setAutoRoleDelegation({ enabled: checked });
        await onChanged("delegation");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      } finally {
        setTogglingDelegation(false);
      }
    },
    [onChanged, subagentsService],
  );

  const openExportDialog = useCallback(() => {
    const customIds = exportableAgents
      .filter((agent) => agent.source === "user")
      .map((agent) => agent.id);
    setSelectedExportIds(
      customIds.length > 0 ? customIds : exportableAgents.map((agent) => agent.id),
    );
    setExportDialogOpen(true);
  }, [exportableAgents]);

  const handleConfirmExport = useCallback(() => {
    const selectedSet = new Set(selectedExportIds);
    const chosen = exportableAgents.filter((agent) => selectedSet.has(agent.id));
    if (chosen.length === 0) return;

    const json = serializeLCodeRoleBundle(chosen);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `lcode-roles-${activeScope}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    setExportDialogOpen(false);
    toast(
      intl.formatMessage(
        { id: "settings.subagents.roleTeam.exportSuccess" },
        { count: String(chosen.length) },
      ),
    );
  }, [activeScope, exportableAgents, intl, selectedExportIds]);

  const handleImportFileSelected = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (file.size > MAX_ROLE_IMPORT_FILE_BYTES) {
        toast(intl.formatMessage({ id: "settings.subagents.roleTeam.importFileTooLarge" }));
        return;
      }
      try {
        const text = await file.text();
        const parsed = parseImportedRoleFile(file.name, text);
        if (parsed.error || parsed.roles.length === 0) {
          toast(intl.formatMessage({ id: "settings.subagents.roleTeam.importParseFailed" }));
          return;
        }
        setPendingImportRoles(parsed.roles);
        setSelectedImportNames(parsed.roles.map((role) => role.name));
        setOverwriteOnImport(false);
        setImportDialogOpen(true);
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [intl],
  );

  const handleConfirmImport = useCallback(async () => {
    const chosenSet = new Set(selectedImportNames.map((name) => name.toLowerCase()));
    const rolesToImport = pendingImportRoles.filter((role) =>
      chosenSet.has(role.name.toLowerCase()),
    );
    if (rolesToImport.length === 0) return;
    setImporting(true);
    try {
      const result = await subagentsService.importRoles({
        roles: rolesToImport,
        scope: activeScope,
        workspacePath: activeScope === "workspace" ? workspacePath : undefined,
        overwrite: overwriteOnImport,
      });
      setImportDialogOpen(false);
      await onChanged("roles");
      if (result.imported.length > 0) {
        toast(
          intl.formatMessage(
            { id: "settings.subagents.roleTeam.importSuccess" },
            {
              imported: String(result.imported.length),
              skipped: String(result.skipped.length),
            },
          ),
        );
      } else if (result.failed.length > 0) {
        toast(
          result.failed[0]?.error ??
            intl.formatMessage({ id: "settings.subagents.roleTeam.importParseFailed" }),
        );
      } else {
        toast(intl.formatMessage({ id: "settings.subagents.roleTeam.importAllSkipped" }));
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }, [
    activeScope,
    intl,
    onChanged,
    overwriteOnImport,
    pendingImportRoles,
    selectedImportNames,
    subagentsService,
    workspacePath,
  ]);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.md,.markdown"
        className="hidden"
        onChange={(event) => void handleImportFileSelected(event)}
      />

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
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canImportToCurrentScope || importing}
              data-testid="settings-import-roles"
              onClick={() => fileInputRef.current?.click()}
            >
              <UploadIcon className="size-3.5" aria-hidden />
              <span>{intl.formatMessage({ id: "settings.subagents.roleTeam.importRoles" })}</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={exportableAgents.length === 0}
              data-testid="settings-export-roles"
              onClick={openExportDialog}
            >
              <DownloadIcon className="size-3.5" aria-hidden />
              <span>{intl.formatMessage({ id: "settings.subagents.roleTeam.exportRoles" })}</span>
            </Button>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-border/70 bg-surface/60 px-2.5 py-1 text-ui-sm text-foreground">
              <span>{intl.formatMessage({ id: "chat.statusPanel.autoDelegation" })}</span>
              <Switch
                aria-label={intl.formatMessage({
                  id: "settings.subagents.roleTeam.autoDelegationToggle",
                })}
                checked={autoRoleDelegation}
                disabled={togglingDelegation}
                data-testid="settings-auto-role-delegation-switch"
                onCheckedChange={(checked) => void handleToggleAutoDelegation(checked)}
              />
            </label>
          </div>
        </div>
      </section>

      <RoleExportDialog
        open={exportDialogOpen}
        onOpenChange={setExportDialogOpen}
        agents={exportableAgents}
        selectedIds={selectedExportIds}
        onSelectedIdsChange={setSelectedExportIds}
        onConfirm={handleConfirmExport}
      />

      <RoleImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
        roles={pendingImportRoles}
        selectedNames={selectedImportNames}
        existingCustomNames={existingCustomNames}
        overwriteExisting={overwriteOnImport}
        importing={importing}
        onSelectedNamesChange={setSelectedImportNames}
        onOverwriteChange={setOverwriteOnImport}
        onConfirm={() => void handleConfirmImport()}
      />
    </>
  );
}
