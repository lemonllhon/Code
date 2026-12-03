import { useEffect, useState, useRef } from "react";
import type { IServiceAccessor } from "@lcode/services";
import type { FileEntry } from "@lcode/shared";
import { ArrowRight, FolderIcon, Search, X } from "lucide-react";
import { Button } from "./components/ui/button.js";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "./components/ui/input-group.js";
import { DirectoryBrowserList } from "./directory-browser/DirectoryBrowserList.js";
import { DirectoryBrowserNewFolderForm } from "./directory-browser/DirectoryBrowserNewFolderForm.js";
import { DirectoryBrowserToolbar } from "./directory-browser/DirectoryBrowserToolbar.js";
import {
  createDirectoryBrowserReadParams,
  createDirectoryBrowserRequestGuard,
  filterDirectoryBrowserEntries,
  formatCreateDirectoryErrorMessage,
  getDirectoryRoot,
  isDirectoryPathInput,
  validateNewDirectoryName,
} from "./directory-browser/directoryBrowserHelpers.js";
import { useLCodeIntl } from "./i18n/IntlProvider.js";
import { logger } from "./logger.js";
import { getContainingDirectoryPath, isAbsoluteFilePath, joinFilePath } from "./lib/path.js";

/**
 * 服务端目录浏览对话框。
 * 通过 fileService.readdir 浏览远程/本地服务器的目录结构，
 * 适用于 web 端无法调用系统原生文件选择器的场景。
 */
export function DirectoryBrowser({
  services,
  onSelect,
  onCancel,
  onPathChange,
  onReadyChange,
  embedded = false,
}: {
  services: IServiceAccessor;
  onSelect: (path: string) => void;
  onCancel: () => void;
  onPathChange?: (path: string) => void;
  onReadyChange?: (ready: boolean) => void;
  embedded?: boolean;
}) {
  const [currentPath, setCurrentPath] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showHiddenDirectories, setShowHiddenDirectories] = useState(false);
  const [homePath, setHomePath] = useState("");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [createFolderError, setCreateFolderError] = useState("");
  const [creatingSubmitting, setCreatingSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const newFolderTriggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const showHiddenDirectoriesRef = useRef(false);
  const requestGuardRef = useRef(createDirectoryBrowserRequestGuard());
  const { intl } = useLCodeIntl();
  const canCreateDirectory = typeof services.fileService.createDirectory === "function";
  const rootPath = getDirectoryRoot(currentPath || homePath);
  const parentPath =
    currentPath.replace(/[\\/]+$/, "") === rootPath.replace(/[\\/]+$/, "")
      ? null
      : getContainingDirectoryPath(currentPath);
  const trimmedInput = inputValue.trim();
  // 路径和筛选共用一个草稿，按明确的路径前缀派生模式，避免两份输入状态互相覆盖。
  const isPathInput = isDirectoryPathInput(trimmedInput);
  const normalizedFilter = isPathInput ? "" : trimmedInput.toLocaleLowerCase();
  const visibleEntries = entries.filter((entry) =>
    entry.name.toLocaleLowerCase().includes(normalizedFilter),
  );
  const canOpenCreateFolder =
    Boolean(currentPath) && !loading && !error && (!isPathInput || trimmedInput === currentPath);
  const isReadyForInput = (
    value: string,
    nextCreatingFolder = creatingFolder,
    nextCreatingSubmitting = creatingSubmitting,
  ) =>
    Boolean(currentPath) &&
    !loading &&
    !error &&
    !nextCreatingFolder &&
    !nextCreatingSubmitting &&
    (!isDirectoryPathInput(value.trim()) || value.trim() === currentPath);
  const ready = isReadyForInput(inputValue);

  // 初始化：获取 homedir 作为起始路径
  useEffect(() => {
    let active = true;
    services.systemService
      .info()
      .then((info) => {
        if (active) {
          setHomePath(info.homedir);
          void navigateTo(info.homedir);
        }
      })
      .catch((err) => {
        if (!active) return;
        logger.error("[DirectoryBrowser] 获取系统信息失败:", err);
        setError(intl.formatMessage({ id: "directoryBrowser.errorSystem" }));
        setLoading(false);
      });
    return () => {
      active = false;
      requestGuardRef.current.begin();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const navigateTo = async (
    path: string,
    nextShowHiddenDirectories = showHiddenDirectoriesRef.current,
  ) => {
    const requestId = requestGuardRef.current.begin();
    // 导航期间原目录不再是可确认目标；失败或旧响应不能让外层提交旧路径，同时收起旧目录的新建草稿。
    setCreatingFolder(false);
    setNewFolderName("");
    setCreateFolderError("");
    setCreatingSubmitting(false);
    onReadyChange?.(false);
    setLoading(true);
    setError("");
    try {
      const result = await services.fileService.readdir(
        createDirectoryBrowserReadParams(path, nextShowHiddenDirectories),
      );
      if (!requestGuardRef.current.isCurrent(requestId)) {
        return;
      }
      const dirs = filterDirectoryBrowserEntries(result);
      setEntries(dirs);
      setCurrentPath(path);
      setInputValue(path);
      onPathChange?.(path);
      onReadyChange?.(true);
      listRef.current?.scrollTo(0, 0);
    } catch (err) {
      if (!requestGuardRef.current.isCurrent(requestId)) {
        return;
      }
      // 过期错误不能覆盖最新导航状态，否则 UI 会展示和当前按钮状态不一致的目录/错误。
      logger.error("[DirectoryBrowser] readdir 失败:", err);
      setError(intl.formatMessage({ id: "directoryBrowser.errorReadDir" }, { error: String(err) }));
    } finally {
      if (requestGuardRef.current.isCurrent(requestId)) {
        setLoading(false);
      }
    }
  };

  const closeCreateFolder = (restoreFocus: boolean) => {
    setCreatingFolder(false);
    setNewFolderName("");
    setCreateFolderError("");
    onReadyChange?.(isReadyForInput(inputValue, false, false));
    if (restoreFocus) {
      queueMicrotask(() => newFolderTriggerRef.current?.focus());
    }
  };

  const handleToggleCreateFolder = () => {
    if (creatingSubmitting) return;
    if (creatingFolder) {
      closeCreateFolder(false);
      return;
    }
    if (!canOpenCreateFolder) return;
    setCreatingFolder(true);
    setNewFolderName("");
    setCreateFolderError("");
    // 展开新建文件夹期间禁止确认父目录，避免未点击“创建”就直接把父目录加入项目。
    onReadyChange?.(false);
  };

  const handleCreateFolderSubmit = async () => {
    if (creatingSubmitting || !currentPath) return;
    const validated = validateNewDirectoryName(newFolderName, currentPath);
    if (!validated.ok) {
      if (validated.reason === "invalid") {
        setCreateFolderError(
          intl.formatMessage({ id: "directoryBrowser.errorCreateFolderInvalidName" }),
        );
      }
      return;
    }
    const createDirectory = services.fileService.createDirectory;
    if (typeof createDirectory !== "function") {
      setCreateFolderError(
        intl.formatMessage({ id: "directoryBrowser.errorCreateFolderUnsupported" }),
      );
      return;
    }
    const requestId = requestGuardRef.current.begin();
    setCreatingSubmitting(true);
    setCreateFolderError("");
    onReadyChange?.(false);
    try {
      const created = await createDirectory({ parentPath: currentPath, name: validated.name });
      if (!requestGuardRef.current.isCurrent(requestId)) {
        return;
      }
      await navigateTo(created.path);
    } catch (err) {
      if (!requestGuardRef.current.isCurrent(requestId)) {
        return;
      }
      logger.error("[DirectoryBrowser] createDirectory 失败:", err);
      setCreatingSubmitting(false);
      setCreateFolderError(
        formatCreateDirectoryErrorMessage(err, (descriptor, values) =>
          intl.formatMessage(descriptor, values),
        ),
      );
    }
  };

  const handleGoUp = () => {
    // 目标设备可能是 Windows；复用跨平台路径工具，盘符根和 UNC share 根不可继续向上。
    if (parentPath && !creatingSubmitting) void navigateTo(parentPath);
  };

  const handleInputSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingSubmitting || !isPathInput) return;
    const target =
      trimmedInput === "~"
        ? homePath
        : /^~[\\/]/.test(trimmedInput)
          ? joinFilePath(homePath, trimmedInput.slice(2))
          : isAbsoluteFilePath(trimmedInput)
            ? trimmedInput
            : joinFilePath(currentPath, trimmedInput);
    void navigateTo(target);
  };

  const handleToggleHiddenDirectories = () => {
    if (creatingSubmitting) return;
    const nextShowHiddenDirectories = !showHiddenDirectoriesRef.current;
    showHiddenDirectoriesRef.current = nextShowHiddenDirectories;
    setShowHiddenDirectories(nextShowHiddenDirectories);
    if (currentPath) {
      void navigateTo(currentPath, nextShowHiddenDirectories);
    }
  };

  const handleSelectCurrentPath = () => {
    if (!ready) return;
    onSelect(currentPath.trim());
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (creatingFolder) {
      e.preventDefault();
      if (!creatingSubmitting) closeCreateFolder(true);
      return;
    }
    onCancel();
  };

  const browserContent = (
    <div className="flex min-h-0 flex-1 flex-col gap-2" data-testid="directory-browser">
      <div className="shrink-0 space-y-2">
        <DirectoryBrowserToolbar
          parentPath={parentPath}
          homePath={homePath}
          canCreateDirectory={canCreateDirectory}
          canOpenCreateFolder={canOpenCreateFolder}
          creatingFolder={creatingFolder}
          creatingSubmitting={creatingSubmitting}
          showHiddenDirectories={showHiddenDirectories}
          newFolderTriggerRef={newFolderTriggerRef}
          onGoUp={handleGoUp}
          onGoHome={() => void navigateTo(homePath)}
          onGoRoot={() => void navigateTo(rootPath)}
          onToggleCreateFolder={handleToggleCreateFolder}
          onToggleHiddenDirectories={handleToggleHiddenDirectories}
        />
        {/* 单行地址栏同时承载路径跳转和名称筛选，把浏览空间还给目录列表。 */}
        <form onSubmit={handleInputSubmit}>
          <InputGroup data-testid="directory-browser-input" className="min-h-9 rounded-lg">
            <InputGroupAddon className="py-0 text-foreground-subtle">
              {isPathInput ? <FolderIcon className="size-4" /> : <Search className="size-4" />}
            </InputGroupAddon>
            <InputGroupInput
              ref={inputRef}
              data-testid="directory-browser-path"
              type="text"
              size="lg"
              value={inputValue}
              disabled={creatingSubmitting}
              aria-label={intl.formatMessage({ id: "directoryBrowser.pathLabel" })}
              onChange={(e) => {
                setInputValue(e.target.value);
                // 未提交的输入不是已浏览目录，不能让外层确认按钮沿用旧路径。
                onReadyChange?.(isReadyForInput(e.target.value));
              }}
              onFocus={(event) => {
                if (isPathInput) event.currentTarget.select();
              }}
              title={intl.formatMessage({ id: "directoryBrowser.inputHelp" })}
              placeholder={intl.formatMessage({
                id: "directoryBrowser.pathPlaceholder",
              })}
              className={`min-h-9 min-w-0 max-sm:text-mobile-input-safe ${isPathInput ? "font-mono" : ""}`}
              autoFocus
            />
            <InputGroupAddon
              align="inline-end"
              className="shrink-0 gap-1 py-0 text-foreground-subtle"
            >
              <span className="whitespace-nowrap text-ui-sm font-normal">
                {intl.formatMessage(
                  { id: "directoryBrowser.count" },
                  { count: visibleEntries.length },
                )}
              </span>
              {inputValue !== currentPath ? (
                <InputGroupButton
                  size="icon-sm"
                  disabled={creatingSubmitting}
                  aria-label={intl.formatMessage({ id: "directoryBrowser.clearInput" })}
                  title={intl.formatMessage({ id: "directoryBrowser.clearInput" })}
                  onClick={() => {
                    setInputValue(currentPath);
                    onReadyChange?.(isReadyForInput(currentPath));
                    inputRef.current?.focus();
                  }}
                >
                  <X className="size-4" />
                </InputGroupButton>
              ) : null}
              {isPathInput ? (
                <InputGroupButton
                  type="submit"
                  size="icon-sm"
                  disabled={creatingSubmitting}
                  aria-label={intl.formatMessage({ id: "directoryBrowser.go" })}
                  title={intl.formatMessage({ id: "directoryBrowser.go" })}
                >
                  <ArrowRight className="size-4" />
                </InputGroupButton>
              ) : null}
            </InputGroupAddon>
          </InputGroup>
        </form>
        {creatingFolder ? (
          <DirectoryBrowserNewFolderForm
            value={newFolderName}
            submitting={creatingSubmitting}
            error={createFolderError}
            onChange={(nextValue) => {
              setNewFolderName(nextValue);
              if (createFolderError) setCreateFolderError("");
            }}
            onSubmit={() => void handleCreateFolderSubmit()}
            onCancel={() => closeCreateFolder(true)}
          />
        ) : null}
      </div>

      {error ? (
        <div role="alert" className="shrink-0 text-ui-sm text-destructive">
          {error}
        </div>
      ) : null}

      <DirectoryBrowserList
        listRef={listRef}
        loading={loading}
        error={error}
        entries={visibleEntries}
        hasFilter={Boolean(normalizedFilter)}
        disabled={creatingSubmitting}
        onNavigate={(path) => void navigateTo(path)}
      />
    </div>
  );

  if (embedded) {
    return browserContent;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/30 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onCancel()}
      onKeyDown={handleKeyDown}
    >
      <div className="flex h-[min(36rem,calc(100vh-4rem))] w-[min(44rem,calc(100vw-2rem))] flex-col rounded-xl border border-border bg-popover p-4 shadow-xl">
        {browserContent}
        {/* 非嵌入模式之前只能继续进入子目录，没有确认当前目录的路径。
            Web 目录浏览器作为独立选择器使用时因此永远拿不到 onSelect 结果。
            这里把确认动作收口到弹窗 footer，选择当前浏览路径并交回上层。 */}
        <div className="mt-3 flex shrink-0 justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="lg"
            className="h-10 min-w-0 px-5 text-ui-base"
            onClick={onCancel}
          >
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            className="h-10 min-w-0 px-5 text-ui-base"
            disabled={!ready}
            onClick={handleSelectCurrentPath}
          >
            {intl.formatMessage({ id: "directoryBrowser.selectDir" })}
          </Button>
        </div>
      </div>
    </div>
  );
}
