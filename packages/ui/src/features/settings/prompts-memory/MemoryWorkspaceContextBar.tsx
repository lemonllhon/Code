import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import type { ProjectMemoryWorkspaceSummary } from "@lcode/services";
import {
  TID_SETTINGS_MEMORY_COUNT,
  TID_SETTINGS_MEMORY_REFRESH,
  TID_SETTINGS_MEMORY_SCOPE_ICON,
  TID_SETTINGS_MEMORY_SCOPE_TRIGGER,
  TID_SETTINGS_MEMORY_STORAGE_SOURCE,
  TID_SETTINGS_MEMORY_WORKSPACE,
} from "@lcode/shared";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import { PluginScopeMenu } from "@/features/settings/plugins-mcp/PluginScopeMenu.js";
import { SettingsResourceHeaderActions } from "@/features/settings/shell/SettingsResourceHeaderActions.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { logger } from "@/shared/lib/logger.js";

export function MemoryWorkspaceContextBar({
  selectedWorkspace,
  workspaces,
  refreshing,
  onScopeKeyChange,
  onRefresh,
}: {
  selectedWorkspace: ProjectMemoryWorkspaceSummary;
  workspaces: ProjectMemoryWorkspaceSummary[];
  refreshing: boolean;
  onScopeKeyChange: (workspaceId: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    if (!copiedPath) return;
    const timer = window.setTimeout(() => setCopiedPath(false), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedPath]);

  const sourceLabel = (workspace: ProjectMemoryWorkspaceSummary) =>
    intl.formatMessage({
      id: `settings.memory.storage.source.${workspace.storageLocation ?? "profile"}`,
    });

  const formatMemoryCount = (count: number) =>
    intl.formatMessage(
      { id: `settings.memory.viewer.memoryCount.${count === 1 ? "one" : "other"}` },
      { count },
    );

  const handleCopyPath = async () => {
    const root = selectedWorkspace.memoryRoot;
    if (!root || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(root);
    } catch (clipboardError) {
      // 非安全上下文（如局域网 HTTP 手机端）无剪贴板权限时降级，不阻断页面交互。
      logger.warn("[MemoryWorkspaceContextBar] 复制记忆目录路径失败", clipboardError);
      return;
    }
    setCopiedPath(true);
  };

  return (
    <TooltipProvider>
      <div
        data-testid="settings-memory-workspace-bar"
        className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 rounded-xl border border-card-border bg-card px-3 py-2"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-2">
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2.5">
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

          <div
            data-testid={TID_SETTINGS_MEMORY_STORAGE_SOURCE}
            className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/60 bg-surface/55 px-2.5 py-1 text-ui-xs text-foreground-subtle"
          >
            <span className="shrink-0 font-medium text-foreground">
              {sourceLabel(selectedWorkspace)}
            </span>
            {selectedWorkspace.memoryRoot ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* 外层 dir=rtl + truncate 从左侧省略公共前缀，内层 bdi dir=ltr 保持路径正序与连续文本节点。 */}
                  <span
                    tabIndex={0}
                    dir="rtl"
                    title={selectedWorkspace.memoryRoot}
                    className="block min-w-0 max-w-full truncate text-left font-mono text-ui-xs text-foreground-subtle outline-none focus-visible:text-foreground"
                  >
                    <bdi dir="ltr">{selectedWorkspace.memoryRoot}</bdi>
                  </span>
                </TooltipTrigger>
                <TooltipContent sideOffset={6} className="max-w-md break-all font-mono">
                  {selectedWorkspace.memoryRoot}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {selectedWorkspace.memoryRoot ? (
            <button
              type="button"
              data-testid="settings-memory-copy-path"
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
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-surface text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
            >
              {copiedPath ? (
                <Check className="size-3.5 text-success" aria-hidden="true" />
              ) : (
                <Copy className="size-3.5" aria-hidden="true" />
              )}
            </button>
          ) : null}
          <SettingsResourceHeaderActions
            onRefresh={() => void onRefresh()}
            refreshing={refreshing}
            refreshTestId={TID_SETTINGS_MEMORY_REFRESH}
            refreshLabel={intl.formatMessage({ id: "settings.memory.viewer.refresh" })}
          />
        </div>
      </div>
    </TooltipProvider>
  );
}
