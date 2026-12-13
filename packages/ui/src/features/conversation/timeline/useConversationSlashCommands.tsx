import { useMemo, useState } from "react";
import {
  findProjectDefinition,
  supportsProjectCombinationRule,
  type LCodeSlashCommand,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { CombinationRuleEditor } from "@/features/settings/prompts-memory/CombinationRuleEditor.js";
import {
  normalizeSlashCommandValue,
  shouldOfferSideSlashCommand,
  type AppSlashCommand,
} from "@/features/composer/slash-commands/slashCommandHelpers.js";

export function useConversationSlashCommands({
  sessionId,
  slashCommands,
  readOnly,
  selectionSideChat,
  canOpenSide,
  openSide,
  workspacePath,
  workspaceIdentity,
  projectId,
}: {
  sessionId: string | null;
  slashCommands?: readonly LCodeSlashCommand[] | null;
  readOnly: boolean;
  selectionSideChat: boolean;
  canOpenSide: boolean;
  openSide: (reference: undefined, forceNew: boolean) => void;
  workspacePath: string;
  workspaceIdentity?: string;
  projectId?: string;
}) {
  const { intl } = useLCodeIntl();
  const base = useBaseWorkspaceServices();
  const { settings } = useSettings(base);
  const [openKey, setOpenKey] = useState<string>();
  const scopeKey = JSON.stringify([sessionId, workspaceIdentity || workspacePath, projectId]);
  const project =
    sessionId && !readOnly && !selectionSideChat && settings
      ? findProjectDefinition(
          settings.projectDefinitions?.projects ?? settings.localProjects,
          workspacePath,
          workspaceIdentity,
          projectId,
        )
      : undefined;
  const active = !!project && !project.archivedAt && supportsProjectCombinationRule(project);
  const cli = useMemo(
    () =>
      new Set((slashCommands ?? []).map((c) => normalizeSlashCommandValue(c.name).toLowerCase())),
    [slashCommands],
  );
  const availableSelectionSideSlashCommandNames = useMemo(
    () =>
      canOpenSide &&
      shouldOfferSideSlashCommand({
        isDraft: !sessionId,
        selectionSideChat,
        readOnly,
        isMobileViewport: false,
      })
        ? ["side", "btw"].filter((name) => !cli.has(name))
        : [],
    [cli, canOpenSide, sessionId, selectionSideChat, readOnly],
  );
  const title = intl.formatMessage({ id: "settings.prompts.combinationRule" });
  const appSlashCommands = useMemo(() => {
    const commands: AppSlashCommand[] = availableSelectionSideSlashCommandNames.map((value) => ({
      value,
      description: intl.formatMessage({ id: "chat.slash.app.side.description" }),
      keywords: ["side", "btw", "side chat", "auxiliary", "辅助对话", "辅助", "侧边"],
      run: () => openSide(undefined, true),
    }));
    if (active && !cli.has("combination-rule"))
      commands.push({
        value: "combination-rule",
        description: title,
        keywords: ["规则", "组合", "协同", "collaboration", "rule"],
        run: () => setOpenKey(scopeKey),
      });
    return commands.length ? commands : undefined;
  }, [availableSelectionSideSlashCommandNames, intl, openSide, active, cli, title, scopeKey]);
  const combinationDialog =
    active && project && openKey === scopeKey ? (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) setOpenKey(undefined);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{title}</DialogTitle>
          <CombinationRuleEditor key={scopeKey} project={project} />
        </DialogContent>
      </Dialog>
    ) : null;
  return { appSlashCommands, availableSelectionSideSlashCommandNames, combinationDialog };
}
