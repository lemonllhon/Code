import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import {
  WORKFLOW_ACTOR_ROLES,
  type AgentSummary,
  type ModelSelection,
  type WorkflowActorRole,
  type WorkflowRoleModelSelectionOverrides,
} from "@lcode/shared";
import {
  SPECIALIST_ROLE_PRESETS,
  isBuiltInSpecialistRoleName,
} from "@lcode/shared/specialist-role-presets";
import type { ModelSelectionView } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import type { ModelSelectGroup } from "@/features/composer/ModelConfigSelect.js";
import { SettingsResourceGroupHeader } from "@/features/settings/shell/SettingsResourceGroupHeader.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PluginInstallEmptyState } from "./PluginInstallEmptyState.js";
import {
  resolveSubagentsCategoryTabs,
  type SubagentsCategoryTab,
} from "./subagentsCategoryTabs.js";
import { WorkflowRoleModelsGroup } from "./WorkflowRoleModelsGroup.js";

export { resolveSubagentsCategoryTabs } from "./subagentsCategoryTabs.js";
export type { SubagentsCategoryTab, SubagentsCategoryTabItem } from "./subagentsCategoryTabs.js";

const BUILT_IN_SPECIALIST_ORDER = new Map<string, number>(
  SPECIALIST_ROLE_PRESETS.map((preset, index) => [preset.name.toLowerCase(), index]),
);

export interface SubagentsCategoryViewProps {
  activeScope: "user" | "workspace";
  query: string;
  selectedTab: SubagentsCategoryTab | null;
  onSelectTab: (tab: SubagentsCategoryTab) => void;
  userAgents: AgentSummary[];
  builtInAgents: AgentSummary[];
  pluginGroups: Array<[string, AgentSummary[]]>;
  renderAgentList: (items: AgentSummary[]) => ReactNode;
  renderPluginGroupTitle: (pluginId: string, items: AgentSummary[]) => string;
  canManageUserAgents: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onAddNew: () => void;
  chatModelSelectGroups: readonly ModelSelectGroup[];
  modelSelectionLoading: boolean;
  modelSelectionView: ModelSelectionView | null;
  workflowRoleOverrides: WorkflowRoleModelSelectionOverrides;
  onWorkflowRoleModelChange: (
    role: WorkflowActorRole,
    selection: ModelSelection | undefined,
  ) => Promise<void>;
}

export function SubagentsCategoryView({
  activeScope,
  query,
  selectedTab,
  onSelectTab,
  userAgents,
  builtInAgents,
  pluginGroups,
  renderAgentList,
  renderPluginGroupTitle,
  canManageUserAgents,
  refreshing,
  onRefresh,
  onAddNew,
  chatModelSelectGroups,
  modelSelectionLoading,
  modelSelectionView,
  workflowRoleOverrides,
  onWorkflowRoleModelChange,
}: SubagentsCategoryViewProps) {
  const { intl } = useLCodeIntl();
  const isSearching = query.trim().length > 0;
  const pluginCount = pluginGroups.reduce((total, [, items]) => total + items.length, 0);
  const { tabs, activeTab } = resolveSubagentsCategoryTabs({
    activeScope,
    builtInCount: builtInAgents.length,
    customCount: userAgents.length,
    pluginCount,
    workflowRoleCount: WORKFLOW_ACTOR_ROLES.length,
    selectedTab,
  });

  const tabLabel = (tab: SubagentsCategoryTab): string => {
    switch (tab) {
      case "builtIn":
        return intl.formatMessage({ id: "settings.subagents.tab.builtIn" });
      case "custom":
        return intl.formatMessage({ id: "settings.subagents.tab.custom" });
      case "plugin":
        return intl.formatMessage({ id: "settings.subagents.tab.plugin" });
      case "workflow":
        return intl.formatMessage({ id: "settings.subagents.tab.workflow" });
    }
  };

  const showBuiltIn = isSearching ? builtInAgents.length > 0 : activeTab === "builtIn";
  const specialistBuiltIns = builtInAgents
    .filter((agent) => isBuiltInSpecialistRoleName(agent.name))
    .sort((left, right) => {
      const leftRank = BUILT_IN_SPECIALIST_ORDER.get(left.name.toLowerCase()) ?? 999;
      const rightRank = BUILT_IN_SPECIALIST_ORDER.get(right.name.toLowerCase()) ?? 999;
      return leftRank - rightRank || left.name.localeCompare(right.name);
    });
  const coreBuiltIns = builtInAgents.filter((agent) => !isBuiltInSpecialistRoleName(agent.name));
  const showCustom = isSearching ? userAgents.length > 0 : activeTab === "custom";
  const showPlugin = isSearching ? pluginGroups.length > 0 : activeTab === "plugin";
  const showWorkflow = activeScope === "user" && (isSearching ? true : activeTab === "workflow");

  const customEmptyTitle = intl.formatMessage({
    id:
      activeScope === "user"
        ? "settings.subagents.customEmptyTitle"
        : "settings.subagents.workspaceEmptyTitle",
  });
  const customEmptyDescription =
    activeScope === "user"
      ? intl.formatMessage(
          { id: "settings.subagents.customEmptyDescription" },
          { builtInCount: String(builtInAgents.length) },
        )
      : intl.formatMessage({ id: "settings.subagents.workspaceEmptyDescription" });

  return (
    <div className="space-y-4">
      {!isSearching ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          {tabs.length > 1 ? (
            <Tabs
              value={activeTab}
              onValueChange={(value) => onSelectTab(value as SubagentsCategoryTab)}
            >
              <TabsList className="flex-wrap" data-testid="subagents-category-tabs">
                {tabs.map((tab) => (
                  <TabsTrigger
                    key={tab.id}
                    value={tab.id}
                    data-testid={`subagents-tab-${tab.id}`}
                    className="px-2.5"
                  >
                    <span>{tabLabel(tab.id)}</span>
                    <span className="text-ui-xs tabular-nums text-foreground-subtlest">
                      {tab.count}
                    </span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : (
            <SettingsResourceGroupHeader
              count={userAgents.length}
              title={intl.formatMessage({ id: "settings.subagents.tab.custom" })}
            />
          )}
          <SettingsResourceHeaderActions
            onRefresh={onRefresh}
            onNew={canManageUserAgents ? onAddNew : undefined}
            newLabel={intl.formatMessage({ id: "settings.subagents.createRoleAction" })}
            refreshing={refreshing}
          />
        </div>
      ) : null}

      {showBuiltIn && builtInAgents.length > 0 ? (
        <div className="space-y-5" data-testid="subagents-panel-builtIn">
          {specialistBuiltIns.length > 0 ? (
            <section className="space-y-3" data-testid="subagents-panel-builtIn-specialists">
              <SettingsResourceGroupHeader
                count={specialistBuiltIns.length}
                title={intl.formatMessage({ id: "settings.subagents.builtInGroup.specialists" })}
              />
              {renderAgentList(specialistBuiltIns)}
            </section>
          ) : null}
          {coreBuiltIns.length > 0 ? (
            <section className="space-y-3" data-testid="subagents-panel-builtIn-core">
              <SettingsResourceGroupHeader
                count={coreBuiltIns.length}
                title={intl.formatMessage({ id: "settings.subagents.builtInGroup.core" })}
              />
              {renderAgentList(coreBuiltIns)}
            </section>
          ) : null}
        </div>
      ) : null}

      {showCustom ? (
        <section className="space-y-3" data-testid="subagents-panel-custom">
          {isSearching ? (
            <SettingsResourceGroupHeader
              count={userAgents.length}
              title={intl.formatMessage({ id: "settings.subagents.tab.custom" })}
            />
          ) : null}
          {userAgents.length > 0 ? (
            renderAgentList(userAgents)
          ) : (
            <PluginInstallEmptyState
              title={customEmptyTitle}
              description={customEmptyDescription}
              actions={
                canManageUserAgents ? (
                  <Button type="button" variant="default" size="lg" onClick={onAddNew}>
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    {intl.formatMessage({ id: "settings.subagents.createRoleAction" })}
                  </Button>
                ) : null
              }
            />
          )}
        </section>
      ) : null}

      {showPlugin
        ? pluginGroups.map(([pluginId, items]) => (
            <section
              key={pluginId}
              className="space-y-3"
              data-testid={`subagents-panel-plugin-${pluginId}`}
            >
              <SettingsResourceGroupHeader
                count={items.length}
                title={renderPluginGroupTitle(pluginId, items)}
              />
              {renderAgentList(items)}
            </section>
          ))
        : null}

      {showWorkflow ? (
        <WorkflowRoleModelsGroup
          disabled={refreshing}
          modelGroups={chatModelSelectGroups}
          modelSelectionLoading={modelSelectionLoading}
          modelSelectionView={modelSelectionView}
          onChange={onWorkflowRoleModelChange}
          overrides={workflowRoleOverrides}
          query={query}
        />
      ) : null}
    </div>
  );
}
