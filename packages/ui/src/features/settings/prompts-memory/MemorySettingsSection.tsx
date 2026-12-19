import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen } from "lucide-react";
import { type IMemoryService, type ProjectMemoryWorkspaceSummary } from "@lcode/services";
import {
  TID_SETTINGS_MEMORY_REFRESH,
  TID_SETTINGS_MEMORY_SCOPE_ICON,
  TID_SETTINGS_MEMORY_SCOPE_TRIGGER,
  TID_SETTINGS_MEMORY_SWITCH,
  TID_SETTINGS_MEMORY_WORKSPACE,
} from "@lcode/shared";
import { runUserAction, runUserActionAsync } from "@/shared/lib/userActionTelemetry.js";
import { Switch } from "@/components/ui/switch.js";
import { TabsContent } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { PluginScopeMenu } from "@/features/settings/plugins-mcp/PluginScopeMenu.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import { SettingsSegmentedTabs } from "@/features/settings/shell/SettingsSegmentedTabs.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { MemorySettingsViewer } from "./MemorySettingsViewer.js";
import { MemoryGovernancePanel } from "./MemoryGovernancePanel.js";
import { MemoryPolicySettingsPanel } from "./MemoryPolicySettingsPanel.js";
import { useMemoryWorkspaceCatalog } from "./hooks/useMemoryWorkspaceCatalog.js";
import { useMemoryWorkspaceGovernance } from "./hooks/useMemoryWorkspaceGovernance.js";
import type {
  MemoryStorageChangeResult,
  MemoryStorageLocation,
} from "@/features/settings/prompts-memory/hooks/useMemoryStorageSettings.js";

type MemorySettingsTab = "library" | "governance" | "settings";

type MemoryCatalogService = Pick<IMemoryService, "listProjectMemories"> &
  Partial<
    Pick<
      IMemoryService,
      | "readProjectMemoryFile"
      | "getWorkspaceGovernance"
      | "setMemoryLocked"
      | "rejectMemoryEntry"
      | "removeRejectedMemory"
      | "undoLastConsolidation"
    >
  >;

export function MemorySettingsSection({
  memoryEnabled,
  memoryObservationEnabled = true,
  composerPredictionsEnabled = false,
  onComposerPredictionsEnabledChange,
  memoryService,
  memoryStorageLocation,
  memoryStorageLocationLoading = false,
  onMemoryEnabledChange,
  onMemoryObservationEnabledChange,
  onMemoryStorageLocationChange,
  onSessionRecallEnabledChange,
  projectMemoryViewerAvailable,
  sessionRecallEnabled,
  workspaceDisplayNames = [],
}: {
  memoryEnabled: boolean;
  memoryObservationEnabled?: boolean;
  composerPredictionsEnabled?: boolean;
  onComposerPredictionsEnabledChange?: (enabled: boolean) => Promise<unknown>;
  memoryService: MemoryCatalogService;
  memoryStorageLocation: MemoryStorageLocation;
  memoryStorageLocationLoading?: boolean;
  onMemoryEnabledChange: (enabled: boolean) => Promise<void>;
  onMemoryObservationEnabledChange?: (enabled: boolean) => Promise<void>;
  onMemoryStorageLocationChange: (
    location: MemoryStorageLocation,
  ) => Promise<MemoryStorageChangeResult>;
  onSessionRecallEnabledChange: (enabled: boolean) => Promise<void>;
  projectMemoryViewerAvailable: boolean;
  sessionRecallEnabled: boolean;
  workspaceDisplayNames?: readonly string[];
}) {
  const { intl } = useLCodeIntl();
  const canBrowse = memoryEnabled && projectMemoryViewerAvailable;
  const [activeTab, setActiveTab] = useState<MemorySettingsTab>(() =>
    canBrowse ? "library" : "settings",
  );
  const prevCanBrowseRef = useRef(canBrowse);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);

  useEffect(() => {
    const prev = prevCanBrowseRef.current;
    prevCanBrowseRef.current = canBrowse;
    if (!canBrowse) {
      setActiveTab("settings");
      setSelectedFileName(null);
    } else if (!prev) {
      setActiveTab("library");
    }
  }, [canBrowse]);

  const {
    catalogAvailableRef,
    catalogState,
    catalogError,
    displayWorkspaces,
    selectedWorkspace,
    setSelectedWorkspaceId,
    previewRefreshVersion,
    refreshCatalog,
  } = useMemoryWorkspaceCatalog(memoryService, canBrowse, workspaceDisplayNames);

  const workspaceGovernance = useMemoryWorkspaceGovernance(
    memoryService,
    selectedWorkspace?.id ?? null,
    canBrowse,
    refreshCatalog,
  );

  const handleRefresh = useCallback(async () => {
    await runUserActionAsync({
      input: { featureId: "settings.memory", action: "refresh_memory", trigger: "button" },
      operation: async () => {
        await refreshCatalog();
        await workspaceGovernance.refresh();
      },
      completed: { resultSource: "platform_result" },
      failureStage: "catalog_refresh",
    });
  }, [refreshCatalog, workspaceGovernance]);

  const handleStorageChange = useCallback(
    async (location: MemoryStorageLocation) => {
      const result = await onMemoryStorageLocationChange(location);
      if (catalogAvailableRef.current) await refreshCatalog();
      return result;
    },
    [catalogAvailableRef, onMemoryStorageLocationChange, refreshCatalog],
  );

  const handleScopeKeyChange = useCallback(
    (workspaceId: string) => {
      runUserAction({
        input: {
          featureId: "settings.memory",
          action: "change_memory_scope",
          trigger: "select",
        },
        operation: () => {
          setSelectedWorkspaceId(workspaceId);
          setSelectedFileName(null);
        },
        completed: { resultSource: "local_commit" },
        failureStage: "local_commit",
      });
    },
    [setSelectedWorkspaceId],
  );

  const handleJumpToFile = useCallback((fileName: string) => {
    setSelectedFileName(fileName);
    setActiveTab("library");
  }, []);

  const readMemoryFile = useMemo(
    () =>
      memoryService.readProjectMemoryFile
        ? (input: { workspaceId: string; fileName: string }) =>
            memoryService.readProjectMemoryFile!(input)
        : undefined,
    [memoryService],
  );

  const sourceLabel = (workspace: ProjectMemoryWorkspaceSummary) =>
    intl.formatMessage({
      id: `settings.memory.storage.source.${workspace.storageLocation ?? "profile"}`,
    });

  const governanceRefreshAction = (
    <SettingsResourceHeaderActions
      onRefresh={() => void handleRefresh()}
      refreshing={catalogState === "loading"}
      refreshTestId={TID_SETTINGS_MEMORY_REFRESH}
      refreshLabel={intl.formatMessage({ id: "settings.memory.viewer.refresh" })}
    />
  );

  const tabItems = [
    {
      value: "library" as const,
      label: intl.formatMessage({ id: "settings.memory.tabs.library" }),
      count: canBrowse && selectedWorkspace ? selectedWorkspace.files.length : undefined,
      disabled: !canBrowse,
      testId: "settings-memory-tab-library",
    },
    {
      value: "governance" as const,
      label: intl.formatMessage({ id: "settings.memory.tabs.governance" }),
      count:
        canBrowse && workspaceGovernance.governance
          ? workspaceGovernance.governance.recall.recallTurns7d
          : undefined,
      disabled: !canBrowse,
      testId: "settings-memory-tab-governance",
    },
    {
      value: "settings" as const,
      label: intl.formatMessage({ id: "settings.memory.tabs.settings" }),
      testId: "settings-memory-tab-settings",
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-card-border bg-card px-4 py-3.5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.memory.workspaceMemory" })}
            </span>
            <SettingsStatusBadge tone={memoryEnabled ? "success" : "neutral"} shape="pill" showDot>
              {intl.formatMessage({
                id: memoryEnabled
                  ? "settings.memory.status.enabled"
                  : "settings.memory.status.disabled",
              })}
            </SettingsStatusBadge>
            {memoryEnabled && memoryObservationEnabled ? (
              <SettingsStatusBadge tone="neutral" shape="pill">
                {intl.formatMessage({ id: "settings.memory.observation.activeBadge" })}
              </SettingsStatusBadge>
            ) : null}
          </div>
          <p className="text-ui-sm leading-5 text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memoryDescription" })}
          </p>
        </div>
        <Switch
          aria-label={intl.formatMessage({ id: "settings.memory.workspaceMemory" })}
          checked={memoryEnabled}
          data-testid={TID_SETTINGS_MEMORY_SWITCH}
          onCheckedChange={(checked) => {
            void onMemoryEnabledChange(checked);
          }}
        />
      </div>

      <SettingsSegmentedTabs
        variant="bar"
        listClassName="justify-start"
        ariaLabel={intl.formatMessage({ id: "settings.memory.tabs.ariaLabel" })}
        value={activeTab}
        onValueChange={setActiveTab}
        items={tabItems}
      >
        <TabsContent value="library" className="mt-4">
          {canBrowse ? (
            <MemorySettingsViewer
              catalogError={catalogError}
              catalogState={catalogState}
              selectedWorkspace={selectedWorkspace}
              workspaces={displayWorkspaces}
              governance={workspaceGovernance.governance}
              selectedFileName={selectedFileName}
              previewRefreshVersion={previewRefreshVersion}
              readMemoryFile={readMemoryFile}
              onSelectFileName={setSelectedFileName}
              onRefresh={handleRefresh}
              onScopeKeyChange={handleScopeKeyChange}
              onToggleLock={workspaceGovernance.toggleLock}
              onRejectFile={workspaceGovernance.rejectFile}
            />
          ) : null}
        </TabsContent>

        <TabsContent value="governance" className="mt-4">
          {!canBrowse ? null : catalogError ? (
            <SettingsNotice tone="destructive" role="alert" action={governanceRefreshAction}>
              {catalogError}
            </SettingsNotice>
          ) : catalogState === "loading" && displayWorkspaces.length === 0 ? (
            <SettingsEmptyState
              role="status"
              description={intl.formatMessage({ id: "settings.memory.viewer.loading" })}
            />
          ) : !selectedWorkspace || !workspaceGovernance.governance ? (
            <SettingsEmptyState
              icon={<FolderOpen />}
              description={intl.formatMessage({ id: "settings.memory.viewer.empty" })}
              action={governanceRefreshAction}
            />
          ) : (
            <MemoryGovernancePanel
              governance={workspaceGovernance.governance}
              memoryObservationEnabled={memoryObservationEnabled}
              onEnableObservation={
                onMemoryObservationEnabledChange
                  ? () => onMemoryObservationEnabledChange(true)
                  : undefined
              }
              onSelectFile={handleJumpToFile}
              onAddRejected={workspaceGovernance.addRejected}
              onRemoveRejected={workspaceGovernance.removeRejected}
              onUndoConsolidation={workspaceGovernance.undoConsolidation}
              workspaceHeader={
                <PluginScopeMenu
                  includeUser={false}
                  selectedScopeKey={selectedWorkspace.id}
                  workspaceOptions={displayWorkspaces.map((workspace) => ({
                    key: workspace.id,
                    label: `${workspace.label} · ${sourceLabel(workspace)}`,
                  }))}
                  onScopeKeyChange={handleScopeKeyChange}
                  triggerIconTestId={TID_SETTINGS_MEMORY_SCOPE_ICON}
                  triggerTestId={TID_SETTINGS_MEMORY_SCOPE_TRIGGER}
                  workspaceOptionTestIdPrefix={TID_SETTINGS_MEMORY_WORKSPACE}
                />
              }
            />
          )}
        </TabsContent>

        <TabsContent value="settings" className="mt-4">
          <MemoryPolicySettingsPanel
            memoryObservationEnabled={memoryObservationEnabled}
            onMemoryObservationEnabledChange={onMemoryObservationEnabledChange}
            memoryStorageLocation={memoryStorageLocation}
            memoryStorageLocationLoading={memoryStorageLocationLoading}
            onMemoryStorageLocationChange={handleStorageChange}
            projectMemoryViewerAvailable={projectMemoryViewerAvailable}
            sessionRecallEnabled={sessionRecallEnabled}
            onSessionRecallEnabledChange={onSessionRecallEnabledChange}
            composerPredictionsEnabled={composerPredictionsEnabled}
            onComposerPredictionsEnabledChange={onComposerPredictionsEnabledChange}
          />
        </TabsContent>
      </SettingsSegmentedTabs>
    </div>
  );
}
