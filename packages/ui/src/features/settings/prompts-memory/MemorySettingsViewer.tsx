import { useEffect, useMemo, useState } from "react";
import { Check, Copy, FolderOpen } from "lucide-react";
import type { ProjectMemoryWorkspaceSummary } from "@lcode/services";
import type { ProjectMemoryGovernanceSnapshot } from "@lcode/shared";
import {
  TID_SETTINGS_MEMORY_COUNT,
  TID_SETTINGS_MEMORY_REFRESH,
  TID_SETTINGS_MEMORY_SCOPE_ICON,
  TID_SETTINGS_MEMORY_SCOPE_TRIGGER,
  TID_SETTINGS_MEMORY_SEARCH_CLEAR,
  TID_SETTINGS_MEMORY_SEARCH_INPUT,
  TID_SETTINGS_MEMORY_STORAGE_SOURCE,
  TID_SETTINGS_MEMORY_WORKSPACE,
} from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";
import { cn } from "@/shared/lib/utils.js";
import { PluginScopeMenu } from "@/features/settings/plugins-mcp/PluginScopeMenu.js";
import { PluginSearchEmptyState } from "@/features/settings/plugins-mcp/PluginInstallEmptyState.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { MemoryFileListRow } from "./MemoryFileListRow.js";
import { MemoryFilePreviewPane } from "./MemoryFilePreviewPane.js";

export type MemoryViewerLoadingState = "idle" | "loading" | "ready" | "error";
type MemoryLibraryFilter = "all" | "locked" | "recalled";

export function MemorySettingsViewer({
  catalogError,
  catalogState,
  selectedWorkspace,
  workspaces,
  governance,
  selectedFileName,
  previewRefreshVersion = 0,
  readMemoryFile,
  onSelectFileName,
  onRefresh,
  onScopeKeyChange,
  onToggleLock,
  onRejectFile,
}: {
  catalogError: string | null;
  catalogState: MemoryViewerLoadingState;
  selectedWorkspace: ProjectMemoryWorkspaceSummary | undefined;
  workspaces: ProjectMemoryWorkspaceSummary[];
  governance?: ProjectMemoryGovernanceSnapshot | null;
  selectedFileName?: string | null;
  previewRefreshVersion?: number;
  readMemoryFile?: (input: {
    workspaceId: string;
    fileName: string;
  }) => Promise<{ content: string; updatedAt: number }>;
  onSelectFileName?: (fileName: string | null) => void;
  onRefresh: () => Promise<void>;
  onScopeKeyChange: (workspaceId: string) => void;
  onToggleLock?: (fileName: string, locked: boolean) => Promise<void>;
  onRejectFile?: (fileName: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<MemoryLibraryFilter>("all");
  const [internalSelectedFile, setInternalSelectedFile] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (!copiedPath) return;
    const timer = window.setTimeout(() => setCopiedPath(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedPath]);

  const formatMemoryCount = (count: number) =>
    intl.formatMessage(
      { id: `settings.memory.viewer.memoryCount.${count === 1 ? "one" : "other"}` },
      { count },
    );

  const lockedSet = useMemo(
    () => new Set(governance?.lockedFiles ?? []),
    [governance?.lockedFiles],
  );
  const perFileRecall = governance?.recall.perFile;

  const filterCounts = useMemo(() => {
    const allFiles = selectedWorkspace?.files ?? [];
    let locked = 0;
    let recalled = 0;
    for (const file of allFiles) {
      if (lockedSet.has(file.name)) locked += 1;
      if ((perFileRecall?.[file.name]?.recalls7d ?? 0) > 0) recalled += 1;
    }
    return { all: allFiles.length, locked, recalled };
  }, [lockedSet, perFileRecall, selectedWorkspace?.files]);

  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const visibleFiles = useMemo(
    () =>
      selectedWorkspace?.files.filter((file) => {
        if (filter === "locked" && !lockedSet.has(file.name)) return false;
        if (filter === "recalled" && (perFileRecall?.[file.name]?.recalls7d ?? 0) === 0) {
          return false;
        }
        if (
          normalizedSearchQuery &&
          !file.name.toLocaleLowerCase().includes(normalizedSearchQuery)
        ) {
          return false;
        }
        return true;
      }) ?? [],
    [filter, lockedSet, normalizedSearchQuery, perFileRecall, selectedWorkspace],
  );

  const activeFileName = selectedFileName !== undefined ? selectedFileName : internalSelectedFile;
  const setActiveFileName = onSelectFileName ?? setInternalSelectedFile;

  const selectedFile = useMemo(() => {
    if (visibleFiles.length === 0) return undefined;
    const exact = activeFileName
      ? visibleFiles.find((file) => file.name === activeFileName)
      : undefined;
    if (exact) return exact;
    return visibleFiles.find((file) => file.kind !== "index") ?? visibleFiles[0];
  }, [activeFileName, visibleFiles]);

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

  const handleCopyPath = async () => {
    const root = selectedWorkspace?.memoryRoot;
    if (!root || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(root);
    } catch (clipboardError) {
      // 非安全上下文（如局域网 HTTP 手机端）无剪贴板权限时降级，不阻断页面交互。
      logger.warn("[MemorySettingsViewer] 复制记忆目录路径失败", clipboardError);
      return;
    }
    setCopiedPath(true);
  };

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

  const selectedRecall = selectedFile ? perFileRecall?.[selectedFile.name] : undefined;

  return (
    <section className="space-y-3">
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
        <div className="flex min-w-0 w-full flex-none items-center justify-end gap-2 sm:w-auto sm:flex-1">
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
          {refreshAction}
        </div>
      </div>

      <div
        data-testid={TID_SETTINGS_MEMORY_STORAGE_SOURCE}
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-surface/45 px-3 py-2 text-ui-xs text-foreground-subtle"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 [overflow-wrap:anywhere]">
          <span className="shrink-0 font-medium text-foreground">
            {sourceLabel(selectedWorkspace)}
          </span>
          {selectedWorkspace.memoryRoot ? (
            <span className="min-w-0 font-mono text-foreground-subtle [overflow-wrap:anywhere]">
              {selectedWorkspace.memoryRoot}
            </span>
          ) : null}
        </div>
        {selectedWorkspace.memoryRoot ? (
          <button
            type="button"
            onClick={() => void handleCopyPath()}
            aria-label={intl.formatMessage({
              id: copiedPath
                ? "settings.memory.viewer.copiedPath"
                : "settings.memory.viewer.copyPath",
            })}
            title={intl.formatMessage({
              id: copiedPath
                ? "settings.memory.viewer.copiedPath"
                : "settings.memory.viewer.copyPath",
            })}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
          >
            {copiedPath ? (
              <Check className="size-3.5 text-success" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ["all", "settings.memory.viewer.filterAll", filterCounts.all],
            ["locked", "settings.memory.viewer.filterLocked", filterCounts.locked],
            ["recalled", "settings.memory.viewer.filterRecalled", filterCounts.recalled],
          ] as const
        ).map(([key, msgId, count]) => (
          <button
            key={key}
            type="button"
            data-testid={`settings-memory-filter-${key}`}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={cn(
              "inline-flex items-center rounded-md border px-2.5 py-1 text-ui-xs font-medium transition-colors",
              filter === key
                ? "border-border-hover bg-selected text-foreground"
                : "border-border bg-surface text-foreground-subtle hover:bg-hover hover:text-foreground",
            )}
          >
            {intl.formatMessage({ id: msgId }, { count })}
          </button>
        ))}
      </div>

      {visibleFiles.length === 0 ? (
        <PluginSearchEmptyState
          label={intl.formatMessage({
            id: normalizedSearchQuery
              ? "settings.memory.viewer.searchEmpty"
              : "settings.memory.viewer.filterEmpty",
          })}
        />
      ) : (
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <div className="min-w-0 max-h-80 overflow-y-auto divide-y divide-border/70 rounded-xl border border-card-border bg-card lg:max-h-120">
            {visibleFiles.map((file) => {
              const fileRecall = perFileRecall?.[file.name];
              return (
                <MemoryFileListRow
                  key={file.name}
                  file={file}
                  isSelected={selectedFile?.name === file.name}
                  isLocked={lockedSet.has(file.name)}
                  recall7d={fileRecall?.recalls7d ?? 0}
                  recall30d={fileRecall?.recalls30d ?? 0}
                  now={now}
                  onSelect={() => setActiveFileName(file.name)}
                  onToggleLock={onToggleLock}
                  onRejectFile={onRejectFile}
                />
              );
            })}
          </div>

          <MemoryFilePreviewPane
            workspaceId={selectedWorkspace.id}
            file={selectedFile}
            now={now}
            locked={selectedFile ? lockedSet.has(selectedFile.name) : false}
            recall7d={selectedRecall?.recalls7d ?? 0}
            recall30d={selectedRecall?.recalls30d ?? 0}
            refreshVersion={previewRefreshVersion}
            readMemoryFile={readMemoryFile}
            onToggleLock={onToggleLock}
            onRejectFile={onRejectFile}
          />
        </div>
      )}
    </section>
  );
}
