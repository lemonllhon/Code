import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, SlidersHorizontal } from "lucide-react";
import type { IMemoryService } from "@lcode/services";
import { TID_SETTINGS_MEMORY_REFRESH, TID_SETTINGS_MEMORY_SWITCH } from "@lcode/shared";
import { runUserAction, runUserActionAsync } from "@/shared/lib/userActionTelemetry.js";
import { Switch } from "@/components/ui/switch.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { MemorySettingsViewer } from "./MemorySettingsViewer.js";
import { MemoryGovernancePanel } from "./MemoryGovernancePanel.js";
import { MemoryPolicySettingsPanel } from "./MemoryPolicySettingsPanel.js";
import { MemoryWorkspaceContextBar } from "./MemoryWorkspaceContextBar.js";
import { useMemoryWorkspaceCatalog } from "./hooks/useMemoryWorkspaceCatalog.js";
import { useMemoryWorkspaceGovernance } from "./hooks/useMemoryWorkspaceGovernance.js";
import type {
  MemoryStorageChangeResult,
  MemoryStorageLocation,
} from "@/features/settings/prompts-memory/hooks/useMemoryStorageSettings.js";

type MemorySettingsTab = "settings" | "library" | "governance";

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

const MEMORY_TAB_TRIGGER_CLASS =
  "min-h-7 flex-none gap-1.5 rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle transition-colors hover:text-foreground data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none";

const MEMORY_TAB_COUNT_CLASS =
  "rounded-sm bg-background/70 px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle";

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

  const fallbackRefreshAction = (
    <SettingsResourceHeaderActions
      onRefresh={() => void handleRefresh()}
      refreshing={catalogState === "loading"}
      refreshTestId={TID_SETTINGS_MEMORY_REFRESH}
      refreshLabel={intl.formatMessage({ id: "settings.memory.viewer.refresh" })}
    />
  );

  const recallTurns7d = workspaceGovernance.governance?.recall.recallTurns7d ?? 0;
  const showSharedWorkspaceBar =
    canBrowse && activeTab !== "settings" && !catalogError && Boolean(selectedWorkspace);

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

      <Tabs
        value={activeTab}
        onValueChange={(nextValue) => setActiveTab(nextValue as MemorySettingsTab)}
        className="gap-0"
      >
        {/* 策略与存储（全局配置）置于最前，右侧以细竖线分隔项目级视图（记忆库 / 召回与治理）。 */}
        <TabsList
          aria-label={intl.formatMessage({ id: "settings.memory.tabs.ariaLabel" })}
          className="inline-flex h-auto min-h-8 w-fit max-w-full flex-wrap items-center justify-start gap-0.5 rounded-xl border border-border bg-surface p-0.5"
        >
          <TabsTrigger
            value="settings"
            data-testid="settings-memory-tab-settings"
            className={MEMORY_TAB_TRIGGER_CLASS}
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            <span>{intl.formatMessage({ id: "settings.memory.tabs.settings" })}</span>
          </TabsTrigger>
          <span aria-hidden="true" className="mx-1 hidden h-4 w-px bg-border sm:inline-block" />
          <TabsTrigger
            value="library"
            disabled={!canBrowse}
            data-testid="settings-memory-tab-library"
            className={MEMORY_TAB_TRIGGER_CLASS}
          >
            <span>{intl.formatMessage({ id: "settings.memory.tabs.library" })}</span>
            {canBrowse && selectedWorkspace ? (
              <span className={MEMORY_TAB_COUNT_CLASS}>{selectedWorkspace.files.length}</span>
            ) : null}
          </TabsTrigger>
          <TabsTrigger
            value="governance"
            disabled={!canBrowse}
            data-testid="settings-memory-tab-governance"
            title={
              recallTurns7d > 0
                ? intl.formatMessage(
                    { id: "settings.memory.tabs.recallBadge" },
                    { count: recallTurns7d },
                  )
                : undefined
            }
            className={MEMORY_TAB_TRIGGER_CLASS}
          >
            <span>{intl.formatMessage({ id: "settings.memory.tabs.governance" })}</span>
            {canBrowse && recallTurns7d > 0 ? (
              <span className={`${MEMORY_TAB_COUNT_CLASS} font-mono`}>
                {intl.formatMessage(
                  { id: "settings.memory.tabs.recallShortBadge" },
                  { count: recallTurns7d },
                )}
              </span>
            ) : null}
          </TabsTrigger>
        </TabsList>

        {showSharedWorkspaceBar && selectedWorkspace ? (
          <div className="mt-4">
            <MemoryWorkspaceContextBar
              selectedWorkspace={selectedWorkspace}
              workspaces={displayWorkspaces}
              refreshing={catalogState === "loading"}
              onScopeKeyChange={handleScopeKeyChange}
              onRefresh={handleRefresh}
            />
          </div>
        ) : null}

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

        <TabsContent value="library" className={showSharedWorkspaceBar ? "mt-3" : "mt-4"}>
          {!canBrowse ? null : catalogError ? (
            <SettingsNotice tone="destructive" role="alert" action={fallbackRefreshAction}>
              {catalogError}
            </SettingsNotice>
          ) : catalogState === "loading" && displayWorkspaces.length === 0 ? (
            <SettingsEmptyState
              role="status"
              description={intl.formatMessage({ id: "settings.memory.viewer.loading" })}
            />
          ) : !selectedWorkspace ? (
            <SettingsEmptyState
              icon={<FolderOpen />}
              description={intl.formatMessage({ id: "settings.memory.viewer.empty" })}
              action={fallbackRefreshAction}
            />
          ) : (
            <MemorySettingsViewer
              selectedWorkspace={selectedWorkspace}
              governance={workspaceGovernance.governance}
              selectedFileName={selectedFileName}
              previewRefreshVersion={previewRefreshVersion}
              readMemoryFile={readMemoryFile}
              onSelectFileName={setSelectedFileName}
              onToggleLock={workspaceGovernance.toggleLock}
              onRejectFile={workspaceGovernance.rejectFile}
            />
          )}
        </TabsContent>

        <TabsContent value="governance" className={showSharedWorkspaceBar ? "mt-3" : "mt-4"}>
          {!canBrowse ? null : catalogError ? (
            <SettingsNotice tone="destructive" role="alert" action={fallbackRefreshAction}>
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
              action={fallbackRefreshAction}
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
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
