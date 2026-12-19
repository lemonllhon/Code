import { useEffect, useMemo, useState } from "react";
import type { ProjectMemoryWorkspaceSummary } from "@lcode/services";
import type { ProjectMemoryGovernanceSnapshot } from "@lcode/shared";
import { TID_SETTINGS_MEMORY_SEARCH_CLEAR, TID_SETTINGS_MEMORY_SEARCH_INPUT } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { PluginSearchEmptyState } from "@/features/settings/plugins-mcp/PluginInstallEmptyState.js";
import { SettingsSearchInput } from "@/features/settings/shell/SettingsSearchInput.js";
import { MemoryFileListRow } from "./MemoryFileListRow.js";
import { MemoryFilePreviewPane } from "./MemoryFilePreviewPane.js";

export type MemoryViewerLoadingState = "idle" | "loading" | "ready" | "error";
type MemoryLibraryFilter = "all" | "locked" | "recalled";

export function MemorySettingsViewer({
  selectedWorkspace,
  governance,
  selectedFileName,
  previewRefreshVersion = 0,
  readMemoryFile,
  onSelectFileName,
  onToggleLock,
  onRejectFile,
}: {
  selectedWorkspace: ProjectMemoryWorkspaceSummary;
  governance?: ProjectMemoryGovernanceSnapshot | null;
  selectedFileName?: string | null;
  previewRefreshVersion?: number;
  readMemoryFile?: (input: {
    workspaceId: string;
    fileName: string;
  }) => Promise<{ content: string; updatedAt: number }>;
  onSelectFileName?: (fileName: string | null) => void;
  onToggleLock?: (fileName: string, locked: boolean) => Promise<void>;
  onRejectFile?: (fileName: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [searchQuery, setSearchQuery] = useState("");
  const [filter, setFilter] = useState<MemoryLibraryFilter>("all");
  const [internalSelectedFile, setInternalSelectedFile] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const lockedSet = useMemo(
    () => new Set(governance?.lockedFiles ?? []),
    [governance?.lockedFiles],
  );
  const perFileRecall = governance?.recall.perFile;

  const filterCounts = useMemo(() => {
    let locked = 0;
    let recalled = 0;
    for (const file of selectedWorkspace.files) {
      if (lockedSet.has(file.name)) locked += 1;
      if ((perFileRecall?.[file.name]?.recalls7d ?? 0) > 0) recalled += 1;
    }
    return { all: selectedWorkspace.files.length, locked, recalled };
  }, [lockedSet, perFileRecall, selectedWorkspace.files]);

  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const visibleFiles = useMemo(
    () =>
      selectedWorkspace.files.filter((file) => {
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
      }),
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

  const selectedRecall = selectedFile ? perFileRecall?.[selectedFile.name] : undefined;

  return (
    <section className="space-y-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5">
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

        {/* 窄屏筛选标签已占一行，搜索框独立满宽以保留可用输入空间。 */}
        <div className="flex min-w-0 w-full flex-none items-center justify-end sm:w-auto sm:flex-1">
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
