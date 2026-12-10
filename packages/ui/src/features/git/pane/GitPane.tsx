/* eslint-disable max-lines -- GitPane 当前集中承载来源切换、diff 懒加载、展开状态和文件变更查找联动；后续拆分需按 Git 面板功能边界单独推进。 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { GitChangeSourceId } from "@lcode/shared";
import { TID_GIT_PANE } from "@lcode/shared";
import { cn } from "@/shared/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { FileTextIcon, RefreshCw } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  type GitPaneFileChange,
  type GitPaneRepositoryState,
} from "@/features/git/hooks/useGitRepository.js";
import { useGitActions } from "@/features/git/hooks/useGitActions.js";
import { useGitPaneDiffs } from "@/features/git/hooks/useGitPaneDiffs.js";
import { GitFileActionButtons } from "./GitFileActionButtons.js";
import { GitDiscardConfirmation } from "./GitDiscardConfirmation.js";
import { useFileContextActions } from "@/features/file-explorer/hooks/useFileContextActions.js";
import { useWorkspaceOpenInEditorTarget } from "@/features/file-explorer/hooks/useWorkspaceOpenInEditorTarget.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { joinFilePath, isAbsoluteFilePath } from "@/shared/lib/path.js";
import { getDiffCacheKey, getGitPaneDiffFindContent, getSourceMessageId } from "./helpers.js";
import { GitPaneChangeCard } from "./GitPaneChangeCard.js";
import { countMatches, getCountedFileChangeFindState } from "./fileChangeFindSearch.js";
import { logger } from "@/shared/lib/logger.js";
import { useLCodeStore } from "@/shared/store/StoreProvider.js";
import { resolveTheme } from "@/styles/useTheme.js";
import { getWorkspaceFileRelativePath } from "@/features/file-explorer/tree/model.js";

const GIT_PANE_CHANGE_ROW_ESTIMATE_PX = 32;
const GIT_PANE_CHANGE_ROW_OVERSCAN = 14;

export function GitPane({
  workspacePath,
  gitState,
  isDesktop,
  selectedSourceId,
  fileChangeFindActiveIndex,
  fileChangeFindNavigationRequestId,
  fileChangeFindQuery,
  onFileChangeFindMatchCountChange,
  onSelectSource,
  onClose: _onClose,
  onRefresh,
  onRevealFileInTree,
  workspaceIdentity,
  workspaceRemoteSessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  gitState: GitPaneRepositoryState;
  isDesktop?: boolean;
  selectedSourceId: GitChangeSourceId;
  fileChangeFindActiveIndex: number;
  fileChangeFindNavigationRequestId: number;
  fileChangeFindQuery: string;
  onFileChangeFindMatchCountChange: (count: number) => void;
  onSelectSource: (sourceId: GitChangeSourceId) => void;
  onClose: () => void;
  onRefresh: () => void;
  onRevealFileInTree?: (path: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const theme = useLCodeStore((state) => state.theme);
  const codePreviewSettings = useLCodeStore((state) => state.codePreviewSettings);
  const workspaceOpenTarget = useWorkspaceOpenInEditorTarget({
    workspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
  });
  const fileActions = useFileContextActions({
    canOpenLocalFileManager: Boolean(isDesktop),
    isRemoteWorkspace:
      Boolean(workspaceRemoteSessionId || workspaceIdentity?.trim()) ||
      workspaceOpenTarget.isRemoteWorkspace,
    remoteTarget: workspaceOpenTarget.remoteTarget,
    workspaceIdentity,
  });
  const resolvedTheme = resolveTheme(theme);
  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [manualRefresh, setManualRefresh] = useState(false);
  const changeListScrollRef = useRef<HTMLDivElement | null>(null);

  const defaultSourceOption = gitState.sourceOptions[0]!;
  const currentSourceOption =
    gitState.sourceOptions.find((option) => option.id === selectedSourceId) ?? defaultSourceOption;
  const currentDataset = gitState.datasets[currentSourceOption.id] ?? gitState.datasets.unstaged;
  const currentChanges = useMemo(
    () => currentDataset.sections.flatMap((section) => section.changes),
    [currentDataset],
  );
  const normalizedFileChangeFindQuery = fileChangeFindQuery.trim();
  const currentError =
    currentSourceOption.id === "last-turn"
      ? currentDataset.error
      : (gitState.error ?? currentDataset.error);
  const currentLoading =
    currentSourceOption.id === "last-turn" ? currentDataset.loading : gitState.loading;
  const showLoading =
    currentLoading &&
    (currentSourceOption.id === "last-turn" ||
      manualRefresh ||
      gitState.revision === 0 ||
      !gitState.summary.isRepository);
  const fileActionsState = useGitActions({
    workspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    sourceId: currentSourceOption.id,
    enabled:
      !currentDataset.readonly &&
      !currentSourceOption.readonly &&
      !currentError &&
      gitState.workspaceKey === (workspaceIdentity?.trim() || workspacePath) &&
      gitState.summary.isRepository &&
      gitState.summary.isGitAvailable &&
      !currentChanges.some((change) => change.isConflicted),
    refreshing: Boolean(currentLoading),
    onRefresh,
  });
  const { gitService } = fileActionsState;
  const {
    entries: diffStateByKey,
    load: loadDiffForChange,
    retainSearchMatch,
    workspaceScope,
  } = useGitPaneDiffs({
    workspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    gitService,
    revision: gitState.revision,
    pinned: expandedPath ? getDiffCacheKey(currentDataset.id, expandedPath) : null,
  });
  useEffect(() => {
    if (!currentLoading) setManualRefresh(false);
  }, [currentLoading]);
  useEffect(() => {
    setManualRefresh(false);
  }, [
    currentSourceOption.id,
    workspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    gitService,
  ]);

  const emptyStateCopy = useMemo(() => {
    if (showLoading) {
      return {
        title: intl.formatMessage({ id: "common.loading" }),
        description: intl.formatMessage({ id: "git.loading.description" }),
      };
    }

    if (currentError) {
      return {
        title: intl.formatMessage({
          id: currentSourceOption.id === "last-turn" ? "git.error.historyTitle" : "git.error.title",
        }),
        description: intl.formatMessage(
          {
            id:
              currentSourceOption.id === "last-turn"
                ? "git.error.historyDescription"
                : "git.error.description",
          },
          { message: currentError },
        ),
      };
    }

    if (currentSourceOption.id === "last-turn") {
      return {
        title: intl.formatMessage({
          id: currentDataset.isSelectedTurn
            ? "git.empty.selectedTurnTitle"
            : "git.empty.lastTurnTitle",
        }),
        description: intl.formatMessage({
          id: currentDataset.isSelectedTurn
            ? "git.empty.selectedTurnDescription"
            : "git.empty.lastTurnDescription",
        }),
      };
    }

    if (!gitState.summary.isGitAvailable) {
      return {
        title: intl.formatMessage({ id: "git.empty.gitUnavailableTitle" }),
        description: intl.formatMessage({
          id: "git.empty.gitUnavailableDescription",
        }),
      };
    }

    if (!gitState.summary.isRepository) {
      return {
        title: intl.formatMessage({ id: "git.empty.notRepositoryTitle" }),
        description: intl.formatMessage({
          id: "git.empty.notRepositoryDescription",
        }),
      };
    }

    if (currentSourceOption.id === "staged" || currentSourceOption.id === "unstaged") {
      return {
        title: intl.formatMessage({ id: `git.empty.${currentSourceOption.id}Title` }),
        description: intl.formatMessage({ id: `git.empty.${currentSourceOption.id}Description` }),
      };
    }
    return {
      title: intl.formatMessage({ id: "git.empty.title" }),
      description: intl.formatMessage({ id: "git.empty.description" }),
    };
  }, [
    currentSourceOption.id,
    currentDataset.isSelectedTurn,
    currentError,
    showLoading,
    gitState.summary.isGitAvailable,
    gitState.summary.isRepository,
    intl,
  ]);

  useEffect(() => {
    if (!expandedPath) {
      return;
    }

    if (!currentChanges.some((change) => change.path === expandedPath)) {
      setExpandedPath(null);
    }
  }, [currentChanges, expandedPath]);

  useEffect(() => {
    if (!expandedPath) {
      return;
    }

    const expandedChange = currentChanges.find((change) => change.path === expandedPath);
    if (!expandedChange) {
      return;
    }

    loadDiffForChange(expandedChange, currentDataset.id);
  }, [currentChanges, currentDataset.id, expandedPath, loadDiffForChange]);

  const findIndexRef = useRef(fileChangeFindActiveIndex);
  findIndexRef.current = fileChangeFindActiveIndex;
  const queryScope = useMemo(
    () => ({
      query: normalizedFileChangeFindQuery.toLocaleLowerCase(),
      source: currentDataset.id,
      workspaceScope,
    }),
    [normalizedFileChangeFindQuery, currentDataset.id, workspaceScope],
  );
  const search = useMemo(
    () => ({
      changes: currentChanges,
      load: loadDiffForChange,
      scope: queryScope,
    }),
    [currentChanges, loadDiffForChange, queryScope],
  );
  const [searchResult, setSearchResult] = useState<{
    scope: typeof queryScope;
    complete: boolean;
    counts: { path: string; count: number }[];
    length: number;
  } | null>(null);
  useEffect(() => {
    let active = true;
    if (search.scope.query) {
      void (async () => {
        const counts: { path: string; count: number }[] = [];
        let total = 0;
        // 同时最多四个文件进入该次查找。命中计数独立于可驱逐的全文，避免反复补读。
        for (let offset = 0; offset < search.changes.length && active; offset += 4) {
          const batch = search.changes.slice(offset, offset + 4);
          const loaded = await Promise.all(
            batch.map(async (change) => {
              const diff = await search.load(change, search.scope.source);
              const content = active ? getGitPaneDiffFindContent(diff) : null;
              return {
                path: change.path,
                diff,
                count: content ? countMatches(content, search.scope.query) : 0,
              };
            }),
          );
          if (!active) return;
          for (const { path, count, diff } of loaded) {
            if (!count) continue;
            if (!total || (findIndexRef.current >= total && findIndexRef.current < total + count))
              retainSearchMatch(getDiffCacheKey(search.scope.source, path), diff);
            total += count;
            counts.push({ path, count });
          }
          if (offset + batch.length < search.changes.length) {
            // 只追加的命中索引用长度冻结本批可见前缀；旧完整结果在后台刷新期间持续可导航。
            const partial = { scope: search.scope, counts, length: counts.length, complete: false };
            setSearchResult((previous) =>
              previous?.scope === search.scope && previous.complete ? previous : partial,
            );
          }
        }
        if (active)
          setSearchResult({ scope: search.scope, counts, length: counts.length, complete: true });
      })();
    } else setSearchResult(null);
    return () => {
      active = false;
      retainSearchMatch(null);
    };
  }, [search, retainSearchMatch]);
  const fileChangeFindState = useMemo(
    () =>
      getCountedFileChangeFindState(
        searchResult?.scope === search.scope ? searchResult.counts : [],
        fileChangeFindActiveIndex,
        searchResult?.scope === search.scope ? searchResult.length : 0,
      ),
    [search, searchResult, fileChangeFindActiveIndex],
  );
  const activeFileChangeFindMatch = fileChangeFindState.activeMatch;
  const changeRowVirtualizer = useVirtualizer({
    count: currentChanges.length,
    getItemKey: (index) => {
      const change = currentChanges[index];
      return change ? `${currentDataset.id}:${change.path}` : `${currentDataset.id}:${index}`;
    },
    getScrollElement: () => changeListScrollRef.current,
    estimateSize: () => GIT_PANE_CHANGE_ROW_ESTIMATE_PX,
    overscan: GIT_PANE_CHANGE_ROW_OVERSCAN,
  });
  // 查找已有显式定位。后台补齐展开行的真实高度时再修正 scrollTop 会抢走用户手动滚动的位置。
  changeRowVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = normalizedFileChangeFindQuery
    ? () => false
    : undefined;
  const virtualChangeRows = changeRowVirtualizer.getVirtualItems();

  useEffect(() => {
    onFileChangeFindMatchCountChange(fileChangeFindState.total);
  }, [fileChangeFindState.total, onFileChangeFindMatchCountChange]);

  useEffect(() => {
    // Review 面板打开时会把数百个未跟踪文件同步挂载，CDP trace 里 click
    // 事件因此出现 600ms+ long task。这里只挂载可视行；展开 diff 后高度变化时重测，
    // 避免后续虚拟行继续沿用折叠态高度。
    changeRowVirtualizer.measure();
  }, [changeRowVirtualizer, currentDataset.id, expandedPath]);

  useEffect(() => {
    if (!activeFileChangeFindMatch) {
      return;
    }

    const activeChange = currentChanges.find(
      (change) => change.path === activeFileChangeFindMatch.path,
    );
    if (!activeChange) {
      return;
    }

    if (expandedPath !== activeFileChangeFindMatch.path) {
      // 当前命中可能位于折叠文件内。
      // 先展开目标文件，再由文本高亮 hook 在真实 DOM 渲染后滚动到命中行。
      setExpandedPath(activeFileChangeFindMatch.path);
    }
    loadDiffForChange(activeChange, currentDataset.id);
  }, [
    activeFileChangeFindMatch,
    currentChanges,
    currentDataset.id,
    expandedPath,
    fileChangeFindNavigationRequestId,
    loadDiffForChange,
  ]);

  const activeMatchPath = activeFileChangeFindMatch?.path;
  const activeMatchInFile = activeFileChangeFindMatch?.matchIndexInFile;
  const activeMatchIndex = currentChanges.findIndex((change) => change.path === activeMatchPath);
  useEffect(() => {
    if (activeMatchIndex < 0) {
      return;
    }

    // 缓存核对会重建 matches/changes 对象。按实际命中和显式导航定位，
    // 不按对象引用重新居中，否则相同快照也会把用户滚动位置拉回文件开头。
    changeRowVirtualizer.scrollToIndex(activeMatchIndex, { align: "center" });
  }, [
    activeMatchIndex,
    activeMatchPath,
    activeMatchInFile,
    normalizedFileChangeFindQuery,
    currentDataset.id,
    changeRowVirtualizer,
    fileChangeFindNavigationRequestId,
  ]);

  const handleSelectSource = (nextSourceId: string) => {
    logger.info(`[GitPane] 切换来源 workspace=${workspacePath} source=${nextSourceId}`);
    onSelectSource(nextSourceId as GitChangeSourceId);
    setExpandedPath(null);
  };

  const handleExpandChange = (change: GitPaneFileChange, nextOpen: boolean) => {
    logger.info(
      `[GitPane] 切换文件展开 workspace=${workspacePath} source=${currentSourceOption.id} path=${change.path} expanded=${nextOpen}`,
    );
    setExpandedPath(nextOpen ? change.path : null);
    if (nextOpen) {
      loadDiffForChange(change, currentDataset.id);
    }
  };

  const resolveChangePath = useCallback(
    (change: GitPaneFileChange) =>
      isAbsoluteFilePath(change.path) ? change.path : joinFilePath(workspacePath, change.path),
    [workspacePath],
  );

  const handleCopyAbsolutePath = useCallback(
    (change: GitPaneFileChange) => {
      void fileActions.copyAbsolutePath({ path: resolveChangePath(change) });
    },
    [fileActions, resolveChangePath],
  );
  const handleCopyRelativePath = useCallback(
    (change: GitPaneFileChange) => {
      void fileActions.copyRelativePath({
        path: resolveChangePath(change),
        relativePath: getWorkspaceFileRelativePath(workspacePath, resolveChangePath(change)),
      });
    },
    [fileActions, resolveChangePath, workspacePath],
  );

  const handleRevealChangeInFileManager = useCallback(
    (change: GitPaneFileChange) => {
      void fileActions.revealInFileManager({
        path: resolveChangePath(change),
        deleted: change.kind === "deleted",
        kind: "file",
      });
    },
    [fileActions, resolveChangePath],
  );

  const handleRevealChangeInFileTree = useCallback(
    (change: GitPaneFileChange) => {
      onRevealFileInTree?.(resolveChangePath(change));
    },
    [onRevealFileInTree, resolveChangePath],
  );

  const contextMenuLabels = useMemo(
    () => ({
      copyAbsolutePath: intl.formatMessage({ id: "fileActions.copyAbsolutePath" }),
      copyRelativePath: intl.formatMessage({ id: "fileActions.copyRelativePath" }),
      revealInFileManager: intl.formatMessage({ id: "git.changeContext.revealInFileManager" }),
      revealInFileTree: intl.formatMessage({ id: "git.changeContext.revealInFileTree" }),
    }),
    [intl],
  );

  return (
    <section
      data-testid={TID_GIT_PANE}
      aria-busy={Boolean(currentLoading)}
      className="flex h-full min-h-0 flex-col bg-background"
    >
      <div className="flex items-center justify-between gap-3 p-3">
        <Select value={currentSourceOption.id} onValueChange={handleSelectSource}>
          <SelectTrigger className="max-w-full" size="lg">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {gitState.sourceOptions.map((option) => (
              <SelectItem key={option.id} value={option.id} disabled={option.disabled}>
                {intl.formatMessage({
                  id:
                    option.id === "last-turn" && gitState.datasets["last-turn"].isSelectedTurn
                      ? "git.source.selectedTurn"
                      : getSourceMessageId(option.id),
                })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="flex items-center gap-2">
          {fileActionsState.available && currentChanges.length > 0 ? (
            <GitFileActionButtons
              all
              staged={currentSourceOption.id === "staged"}
              disabled={!fileActionsState.canRun || fileActionsState.pending}
              onAction={(action) =>
                fileActionsState.run(
                  action,
                  currentChanges.map((change) => change.workspaceRelativePath),
                )
              }
            />
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="lg"
            className="disabled:opacity-100"
            disabled={Boolean(currentLoading)}
            onClick={() => {
              setManualRefresh(true);
              onRefresh();
            }}
          >
            <RefreshCw className={cn("size-3.5", showLoading && "animate-spin")} />
            {intl.formatMessage({ id: "git.action.refresh" })}
          </Button>
        </div>
      </div>

      {fileActionsState.error ? (
        <p
          role="alert"
          data-testid="git-file-operation-error"
          className="px-3 pb-2 text-ui-sm text-destructive"
        >
          {fileActionsState.error}
        </p>
      ) : null}
      <GitDiscardConfirmation
        confirmation={fileActionsState.confirmation}
        pending={fileActionsState.pending}
        canConfirm={fileActionsState.canRun}
        onCancel={fileActionsState.cancelDiscard}
        onConfirm={fileActionsState.confirmDiscard}
      />
      {currentSourceOption.id === "last-turn" && currentDataset.isSelectedTurn ? (
        <div className="flex items-center justify-between gap-2 px-3 pb-2 text-ui-sm text-foreground-subtle">
          <span>{intl.formatMessage({ id: "git.source.selectedTurnReadonly" })}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onSelectSource("last-turn")}
          >
            {intl.formatMessage({ id: "git.source.returnLastTurn" })}
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        {currentChanges.length > 0 ? (
          <div ref={changeListScrollRef} className="h-full min-h-0 w-full overflow-auto">
            <div
              className="relative w-full min-w-0"
              style={{ height: `${changeRowVirtualizer.getTotalSize()}px` }}
            >
              {virtualChangeRows.map((virtualRow) => {
                const change = currentChanges[virtualRow.index];
                if (!change) {
                  return null;
                }

                const isExpanded = expandedPath === change.path;
                const diffCacheKey = getDiffCacheKey(currentDataset.id, change.path);
                const cachedDiffState = diffStateByKey[diffCacheKey];
                const diffState = change.diff ?? cachedDiffState?.diff ?? null;
                const isDiffLoading =
                  isExpanded && !diffState && (!cachedDiffState || cachedDiffState.loading);

                return (
                  <div
                    key={virtualRow.key}
                    ref={changeRowVirtualizer.measureElement}
                    className="absolute left-0 w-full min-w-0"
                    data-git-pane-change-virtual-row
                    data-index={virtualRow.index}
                    // transform 定位会让行内 sticky 文件名失效，展开大 diff 后标题不再置顶。
                    // 改用 top 偏移保留虚拟滚动布局，同时让 sticky 继续以滚动容器为参照。
                    style={{ top: `${virtualRow.start}px` }}
                  >
                    <GitPaneChangeCard
                      actions={
                        fileActionsState.available ? (
                          <GitFileActionButtons
                            staged={currentSourceOption.id === "staged"}
                            disabled={!fileActionsState.canRun || fileActionsState.pending}
                            onAction={(action) =>
                              fileActionsState.run(action, [change.workspaceRelativePath])
                            }
                          />
                        ) : undefined
                      }
                      change={change}
                      contextMenuLabels={contextMenuLabels}
                      diffState={diffState}
                      isDiffLoading={isDiffLoading}
                      isExpanded={isExpanded}
                      canRevealInFileManager={fileActions.canRevealInFileManager({
                        path: resolveChangePath(change),
                        deleted: change.kind === "deleted",
                      })}
                      codePreviewSettings={codePreviewSettings}
                      resolvedTheme={resolvedTheme}
                      onCopyAbsolutePath={handleCopyAbsolutePath}
                      onCopyRelativePath={handleCopyRelativePath}
                      onOpenChange={handleExpandChange}
                      onRevealInFileManager={handleRevealChangeInFileManager}
                      onRevealInFileTree={
                        onRevealFileInTree ? handleRevealChangeInFileTree : undefined
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <FileTextIcon className="size-8 text-foreground-subtlest" />
            <p className="mt-3 text-ui-base font-medium text-foreground">{emptyStateCopy.title}</p>
            <p className="mt-1 text-ui-base text-foreground-subtle">{emptyStateCopy.description}</p>
          </div>
        )}
      </div>
    </section>
  );
}
