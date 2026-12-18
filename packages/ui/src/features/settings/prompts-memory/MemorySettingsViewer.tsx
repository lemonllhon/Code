import { useEffect, useMemo, useState } from "react";
import { FolderOpen, Lock, ShieldBan, Unlock } from "lucide-react";
import type { ProjectMemoryWorkspaceSummary } from "@lcode/services";
import type {
  ProjectMemoryGovernanceSnapshot,
  ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import {
  TID_SETTINGS_MEMORY_COUNT,
  TID_SETTINGS_MEMORY_FILE,
  TID_SETTINGS_MEMORY_FILE_EDITOR_ACTIONS,
  TID_SETTINGS_MEMORY_FILE_ICON,
  TID_SETTINGS_MEMORY_FILE_NAME,
  TID_SETTINGS_MEMORY_FILE_UPDATED_AT,
  TID_SETTINGS_MEMORY_REFRESH,
  TID_SETTINGS_MEMORY_SCOPE_ICON,
  TID_SETTINGS_MEMORY_SCOPE_TRIGGER,
  TID_SETTINGS_MEMORY_SEARCH_CLEAR,
  TID_SETTINGS_MEMORY_SEARCH_INPUT,
  TID_SETTINGS_MEMORY_WORKSPACE,
  TID_SETTINGS_MEMORY_STORAGE_SOURCE,
  testId,
} from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  FileDisplayIcon,
  resolveFileDisplayDescriptor,
} from "@/features/file-explorer/model/FileDisplay.js";
import { PluginScopeMenu } from "@/features/settings/plugins-mcp/PluginScopeMenu.js";
import { PluginSearchEmptyState } from "@/features/settings/plugins-mcp/PluginInstallEmptyState.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import {
  SettingsResourceGroupHeader,
  SettingsResourceList,
} from "@/features/settings/shell/SettingsResourceGroup.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { formatMemoryUpdatedAt } from "./memoryUpdatedAt.js";
import { MemoryGovernancePanel } from "./MemoryGovernancePanel.js";
import { WorkspaceEditorButtonGroup } from "@/features/file-explorer/WorkspaceEditorButtonGroup.js";

export type MemoryViewerLoadingState = "idle" | "loading" | "ready" | "error";

export function MemorySettingsViewer({
  catalogError,
  catalogState,
  selectedWorkspace,
  workspaces,
  governance,
  onRefresh,
  onScopeKeyChange,
  onToggleLock,
  onRejectFile,
  onAddRejected,
  onRemoveRejected,
  onUndoConsolidation,
}: {
  catalogError: string | null;
  catalogState: MemoryViewerLoadingState;
  selectedWorkspace: ProjectMemoryWorkspaceSummary | undefined;
  workspaces: ProjectMemoryWorkspaceSummary[];
  governance?: ProjectMemoryGovernanceSnapshot | null;
  onRefresh: () => Promise<void>;
  onScopeKeyChange: (workspaceId: string) => void;
  onToggleLock?: (fileName: string, locked: boolean) => Promise<void>;
  onRejectFile?: (fileName: string) => Promise<void>;
  onAddRejected?: (text: string) => Promise<void>;
  onRemoveRejected?: (id: string) => Promise<void>;
  onUndoConsolidation?: () => Promise<ProjectMemoryUndoConsolidationResult | null>;
}) {
  const { intl, locale } = useLCodeIntl();
  const [searchQuery, setSearchQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);
  const formatMemoryCount = (count: number) =>
    intl.formatMessage(
      {
        id: `settings.memory.viewer.memoryCount.${count === 1 ? "one" : "other"}`,
      },
      { count },
    );
  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const visibleFiles = useMemo(
    () =>
      selectedWorkspace?.files.filter((file) =>
        file.name.toLocaleLowerCase().includes(normalizedSearchQuery),
      ) ?? [],
    [normalizedSearchQuery, selectedWorkspace],
  );
  const refreshAction = (
    <SettingsResourceHeaderActions
      onRefresh={() => void onRefresh()}
      refreshing={catalogState === "loading"}
      refreshTestId={TID_SETTINGS_MEMORY_REFRESH}
      refreshLabel={intl.formatMessage({ id: "settings.memory.viewer.refresh" })}
    />
  );
  const sourceLabel = (workspace: ProjectMemoryWorkspaceSummary) =>
    intl.formatMessage({
      id: `settings.memory.storage.source.${workspace.storageLocation ?? "profile"}`,
    });

  if (catalogError) {
    return (
      <SettingsNotice tone="destructive" role="alert" action={refreshAction}>
        {catalogError}
      </SettingsNotice>
    );
  }

  if (catalogState === "loading" && workspaces.length === 0) {
    return (
      <SettingsEmptyState
        role="status"
        description={intl.formatMessage({ id: "settings.memory.viewer.loading" })}
      />
    );
  }

  if (!selectedWorkspace) {
    return (
      <SettingsEmptyState
        icon={<FolderOpen />}
        description={intl.formatMessage({ id: "settings.memory.viewer.empty" })}
        action={refreshAction}
      />
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3">
          <PluginScopeMenu
            includeUser={false}
            selectedScopeKey={selectedWorkspace.id}
            workspaceOptions={workspaces.map((workspace) => ({
              key: workspace.id,
              label: `${workspace.label} · ${sourceLabel(workspace)}`,
            }))}
            onScopeKeyChange={onScopeKeyChange}
            triggerIconTestId={TID_SETTINGS_MEMORY_SCOPE_ICON}
            triggerTestId={TID_SETTINGS_MEMORY_SCOPE_TRIGGER}
            workspaceOptionTestIdPrefix={TID_SETTINGS_MEMORY_WORKSPACE}
          />
          <div className="h-4 w-px bg-border" aria-hidden="true" />
          <span
            data-testid={TID_SETTINGS_MEMORY_COUNT}
            className="shrink-0 text-ui-sm text-foreground-subtle"
          >
            {formatMemoryCount(selectedWorkspace.files.length)}
          </span>
        </div>
        {/* 窄屏 scope 与数量已占一行，搜索不能按 flex-1 被压成图标宽度。 */}
        <div className="flex min-w-0 w-full flex-none flex-wrap items-center justify-end gap-2 sm:w-auto sm:flex-1">
          <SettingsSearchInput
            containerClassName="w-full sm:w-64"
            clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
            clearTestId={TID_SETTINGS_MEMORY_SEARCH_CLEAR}
            data-testid={TID_SETTINGS_MEMORY_SEARCH_INPUT}
            value={searchQuery}
            onClear={() => setSearchQuery("")}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={intl.formatMessage({
              id: "settings.memory.viewer.searchPlaceholder",
            })}
          />
        </div>
      </div>

      <div
        data-testid={TID_SETTINGS_MEMORY_STORAGE_SOURCE}
        className="min-w-0 space-y-1 rounded-xl border border-card-border bg-surface/50 px-4 py-3 text-ui-sm text-foreground-subtle [overflow-wrap:anywhere]"
      >
        <p className="font-medium text-foreground">{sourceLabel(selectedWorkspace)}</p>
        {selectedWorkspace.memoryRoot ? (
          <p className="font-mono text-foreground-subtle">{selectedWorkspace.memoryRoot}</p>
        ) : null}
      </div>

      {governance ? (
        <MemoryGovernancePanel
          governance={governance}
          onAddRejected={onAddRejected}
          onRemoveRejected={onRemoveRejected}
          onUndoConsolidation={onUndoConsolidation}
        />
      ) : null}

      {normalizedSearchQuery && visibleFiles.length === 0 ? (
        <PluginSearchEmptyState
          label={intl.formatMessage({
            id: "settings.memory.viewer.searchEmpty",
          })}
        />
      ) : (
        <div className="space-y-3">
          <SettingsResourceGroupHeader
            title={intl.formatMessage({ id: "settings.memory.viewer.files" })}
            count={visibleFiles.length}
            actions={refreshAction}
          />
          <SettingsResourceList
            items={visibleFiles}
            getKey={(file) => file.name}
            renderItem={(file) => (
              <div className="flex min-w-0 items-center transition-colors hover:bg-hover/50">
                <div
                  data-testid={testId(TID_SETTINGS_MEMORY_FILE, file.name)}
                  className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left"
                >
                  <span
                    data-testid={testId(TID_SETTINGS_MEMORY_FILE_ICON, file.name)}
                    className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-surface"
                  >
                    <FileDisplayIcon
                      src={resolveFileDisplayDescriptor(file.path).fileIconSrc}
                      size={16}
                      className="size-4 shrink-0"
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        data-testid={testId(TID_SETTINGS_MEMORY_FILE_NAME, file.name)}
                        className="truncate text-ui-base font-medium text-foreground"
                      >
                        {file.name}
                      </span>
                      {governance?.lockedFiles.includes(file.name) ? (
                        <SettingsStatusBadge tone="brand" shape="pill">
                          {intl.formatMessage({ id: "settings.memory.governance.lockedBadge" })}
                        </SettingsStatusBadge>
                      ) : null}
                      {governance?.recall.perFile[file.name]?.recalls30d ? (
                        <SettingsStatusBadge
                          tone="neutral"
                          shape="pill"
                          className="font-mono tabular-nums"
                        >
                          {intl.formatMessage(
                            { id: "settings.memory.governance.fileRecallBadge" },
                            {
                              d7: governance.recall.perFile[file.name]!.recalls7d,
                              d30: governance.recall.perFile[file.name]!.recalls30d,
                            },
                          )}
                        </SettingsStatusBadge>
                      ) : null}
                    </span>
                    <span
                      data-testid={testId(TID_SETTINGS_MEMORY_FILE_UPDATED_AT, file.name)}
                      className="mt-0.5 block truncate text-ui-sm text-foreground-subtle"
                    >
                      {formatMemoryUpdatedAt({
                        formatMessage: intl.formatMessage,
                        locale,
                        now,
                        updatedAt: file.updatedAt,
                      })}
                    </span>
                  </span>
                </div>
                <span
                  data-testid={testId(TID_SETTINGS_MEMORY_FILE_EDITOR_ACTIONS, file.name)}
                  className="mr-3 flex shrink-0 items-center gap-1"
                >
                  {file.kind !== "index" && onToggleLock ? (
                    <button
                      type="button"
                      data-testid={`memory-lock-${file.name}`}
                      aria-label={intl.formatMessage({
                        id: governance?.lockedFiles.includes(file.name)
                          ? "settings.memory.governance.unlock"
                          : "settings.memory.governance.lock",
                      })}
                      title={intl.formatMessage({
                        id: governance?.lockedFiles.includes(file.name)
                          ? "settings.memory.governance.unlock"
                          : "settings.memory.governance.lock",
                      })}
                      onClick={() =>
                        void onToggleLock(file.name, !governance?.lockedFiles.includes(file.name))
                      }
                      className="inline-flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
                    >
                      {governance?.lockedFiles.includes(file.name) ? (
                        <Lock className="size-3.5 text-primary" aria-hidden="true" />
                      ) : (
                        <Unlock className="size-3.5" aria-hidden="true" />
                      )}
                    </button>
                  ) : null}
                  {file.kind !== "index" && onRejectFile ? (
                    <button
                      type="button"
                      data-testid={`memory-reject-${file.name}`}
                      aria-label={intl.formatMessage({
                        id: "settings.memory.governance.rejectFile",
                      })}
                      title={intl.formatMessage({
                        id: "settings.memory.governance.rejectFile",
                      })}
                      onClick={() => void onRejectFile(file.name)}
                      className="inline-flex size-7 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover hover:text-foreground"
                    >
                      <ShieldBan className="size-3.5" aria-hidden="true" />
                    </button>
                  ) : null}
                  <WorkspaceEditorButtonGroup workspaceAbsPath={file.path} />
                </span>
              </div>
            )}
          />
        </div>
      )}
    </section>
  );
}
