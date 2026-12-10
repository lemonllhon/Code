import { TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PluginScopeMenu } from "./PluginScopeMenu.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";

export type PluginsSectionTabTarget = "plugins" | "mcps" | "skills" | "commands";

function getPluginTabCountClass(
  tab: PluginsSectionTabTarget,
  selectedTab: PluginsSectionTabTarget,
): string {
  return tab === selectedTab
    ? "text-ui-sm text-foreground-subtle"
    : "text-ui-sm text-foreground-subtlest";
}

export interface PluginsSectionToolbarProps {
  mode: "plugin" | "mcp" | "skill" | "command";
  selectedScopeKey: string;
  selectedTab: PluginsSectionTabTarget;
  workspaceTabs: WorkspaceTabState[];
  capabilityCounts: {
    plugins: number;
    mcps: number;
    skills: number;
    commands: number;
  };
  searchQuery: string;
  onScopeKeyChange: (key: string) => void;
  onSearchChange: (value: string) => void;
}

export function PluginsSectionToolbar({
  mode,
  selectedScopeKey,
  selectedTab,
  workspaceTabs,
  capabilityCounts,
  searchQuery,
  onScopeKeyChange,
  onSearchChange,
}: PluginsSectionToolbarProps) {
  const { intl } = useLCodeIntl();

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <PluginScopeMenu
          align="start"
          selectedScopeKey={selectedScopeKey}
          triggerTestId="plugin-settings-scope-trigger"
          userOptionTestId="plugin-settings-scope-user-option"
          workspaceOptionTestIdPrefix="plugin-settings-scope-option"
          workspaceTabs={workspaceTabs}
          onScopeKeyChange={onScopeKeyChange}
        />
        <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
        {mode === "plugin" ? (
          <TabsList variant="line" className="h-7 max-w-full gap-1 overflow-x-auto p-0">
            <TabsTrigger
              value="plugins"
              className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected after:hidden"
            >
              {intl.formatMessage({ id: "settings.plugin.tab.plugins" })}
              <span className={getPluginTabCountClass("plugins", selectedTab)}>
                {capabilityCounts.plugins}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="mcps"
              className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected after:hidden"
            >
              {intl.formatMessage({ id: "settings.plugin.tab.mcps" })}
              <span className={getPluginTabCountClass("mcps", selectedTab)}>
                {capabilityCounts.mcps}
              </span>
            </TabsTrigger>
            <TabsTrigger
              value="skills"
              className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected after:hidden"
            >
              {intl.formatMessage({ id: "settings.plugin.tab.skills" })}
              <span className={getPluginTabCountClass("skills", selectedTab)}>
                {capabilityCounts.skills}
              </span>
            </TabsTrigger>
          </TabsList>
        ) : (
          <div
            data-independent-capability-count="true"
            className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground"
          >
            <span>
              {intl.formatMessage({
                id:
                  mode === "mcp"
                    ? "settings.plugin.tab.mcps"
                    : mode === "skill"
                      ? "settings.plugin.tab.skills"
                      : "settings.plugin.tab.commands",
              })}
            </span>
            <span className="text-ui-sm text-foreground-subtle">
              {mode === "mcp"
                ? capabilityCounts.mcps
                : mode === "skill"
                  ? capabilityCounts.skills
                  : capabilityCounts.commands}
            </span>
          </div>
        )}
      </div>
      <SettingsSearchInput
        data-testid="plugin-settings-search"
        containerClassName="w-full sm:ml-auto sm:w-64"
        clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
        value={searchQuery}
        onClear={() => onSearchChange("")}
        onChange={(event) => onSearchChange(event.target.value)}
        placeholder={intl.formatMessage({
          id:
            selectedTab === "plugins"
              ? "settings.plugin.plugins.searchPlaceholder"
              : selectedTab === "mcps"
                ? "settings.mcp.searchPlaceholder"
                : selectedTab === "skills"
                  ? "settings.skills.searchPlaceholder"
                  : "settings.commands.searchPlaceholder",
        })}
      />
    </div>
  );
}
