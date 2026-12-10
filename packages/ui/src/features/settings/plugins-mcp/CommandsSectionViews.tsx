import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import type {
  CommandConfig,
  LCodeAvailablePluginSummary,
  LCodeCommand,
  PluginCommand,
  UserCommand,
} from "@lcode/shared";
import { isPluginCommand, isUserCommand, LCODE_COMMAND_AGENT_SOURCE } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { CommandCard, isEditableUserCommand } from "./CommandCard.js";
import { CommandForm } from "./CommandForm.js";
import { SettingsBreadcrumbReporter } from "@/features/settings/shell/SettingsHeaderBreadcrumb.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import {
  SettingsResourceGroupHeader,
  SettingsResourceList,
} from "@/features/settings/shell/SettingsResourceGroup.js";
import { PluginInstallEmptyState } from "./PluginInstallEmptyState.js";
import { resolvePluginDisplayName } from "./pluginStoreListing.js";
import { getCanonicalPluginCommandId } from "./commandPluginGrouping.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";

export function CommandEditorView({
  editingCommand,
  formScopeKey,
  workspaceTabs,
  saving,
  saveDisabled,
  onScopeKeyChange,
  onSave,
  onCancel,
  onDelete,
}: {
  editingCommand: UserCommand | null;
  formScopeKey: string;
  workspaceTabs: WorkspaceTabState[];
  saving: boolean;
  saveDisabled: boolean;
  onScopeKeyChange: (scopeKey: string) => void;
  onSave: (config: CommandConfig, scopeKey: string) => Promise<void>;
  onCancel: () => void;
  onDelete: (command: LCodeCommand) => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <div className="space-y-6">
      <SettingsBreadcrumbReporter
        items={[
          {
            label: editingCommand?.name ?? intl.formatMessage({ id: "settings.commands.addNew" }),
          },
        ]}
        onSectionSelect={onCancel}
      />
      <div className="space-y-4">
        <div className="space-y-1">
          <h3 className="text-ui-xl font-semibold text-foreground">
            {editingCommand
              ? intl.formatMessage({ id: "settings.commands.edit" })
              : intl.formatMessage({ id: "settings.commands.addNew" })}
          </h3>
          <p className="text-ui-base text-foreground-subtle">
            {editingCommand
              ? intl.formatMessage({ id: "settings.commands.editDescription" })
              : intl.formatMessage({ id: "settings.commands.addDescription" })}
          </p>
        </div>
        <CommandForm
          initial={editingCommand ?? undefined}
          agentSource={editingCommand?.agentSource ?? LCODE_COMMAND_AGENT_SOURCE}
          scopeKey={formScopeKey}
          workspaceTabs={workspaceTabs}
          onScopeKeyChange={onScopeKeyChange}
          onSave={onSave}
          onCancel={onCancel}
          onDelete={editingCommand ? onDelete : undefined}
          saving={saving}
          saveDisabled={saveDisabled}
        />
      </div>
    </div>
  );
}

export function CommandsGroupedContent({
  localCommands,
  pluginCommandGroups,
  pluginListingById,
  directInstalledCommandCount,
  hideInstalledGroup,
  searchQuery,
  operatingCommandId,
  importDisabled,
  onRefresh,
  onImport,
  onAddNew,
  onEdit,
  onToggle,
}: {
  localCommands: LCodeCommand[];
  pluginCommandGroups: Array<[string, PluginCommand[]]>;
  pluginListingById: ReadonlyMap<string, LCodeAvailablePluginSummary["listing"]>;
  directInstalledCommandCount: number;
  hideInstalledGroup: boolean;
  searchQuery: string;
  operatingCommandId: string | null;
  importDisabled: boolean;
  onRefresh: () => void;
  onImport: () => void;
  onAddNew: () => void;
  onEdit: (command: LCodeCommand) => void;
  onToggle: (command: LCodeCommand, enabled: boolean) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const renderCommandList = (items: LCodeCommand[]) => (
    <SettingsResourceList
      items={items}
      getKey={(command) => command.id}
      renderItem={(command) => (
        <CommandCard
          command={command}
          onEdit={isEditableUserCommand(command) ? onEdit : undefined}
          onToggle={isUserCommand(command) ? onToggle : undefined}
          isOperating={operatingCommandId === command.id}
          pluginIconItem={
            isPluginCommand(command)
              ? {
                  name: command.pluginName,
                  listing: pluginListingById.get(getCanonicalPluginCommandId(command)),
                }
              : undefined
          }
        />
      )}
    />
  );

  return (
    <div className="space-y-6">
      <section className={hideInstalledGroup ? "hidden" : "space-y-4"}>
        <SettingsResourceGroupHeader
          actions={
            <SettingsResourceHeaderActions
              onRefresh={onRefresh}
              onImport={onImport}
              onNew={onAddNew}
              importDisabled={importDisabled}
            />
          }
          count={localCommands.length}
          title={intl.formatMessage({ id: "settings.plugin.commands.installed" })}
        />
        {localCommands.length > 0 ? (
          renderCommandList(localCommands)
        ) : directInstalledCommandCount === 0 && !searchQuery.trim() ? (
          <PluginInstallEmptyState
            title={intl.formatMessage({ id: "settings.plugin.commands.emptyInstalledTitle" })}
            description={intl.formatMessage({
              id: "settings.plugin.commands.emptyInstalledDescription",
            })}
            actions={
              <Button type="button" variant="default" size="lg" onClick={onAddNew}>
                <Plus data-icon="inline-start" aria-hidden="true" />
                {intl.formatMessage({ id: "settings.create.action" })}
              </Button>
            }
          />
        ) : null}
      </section>
      {pluginCommandGroups.map(([pluginId, items]) => (
        <section key={pluginId} className="space-y-4">
          <SettingsResourceGroupHeader
            count={items.length}
            title={resolvePluginDisplayName(
              {
                name: items[0]?.pluginName ?? pluginId,
                listing: pluginListingById.get(pluginId),
              },
              locale,
            )}
          />
          {renderCommandList(items)}
        </section>
      ))}
    </div>
  );
}
