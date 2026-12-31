import { useState } from "react";
import { isRemoteWorkspaceIdentity, TID_FOOTER_DESKTOP_ASSISTANT_BUTTON } from "@lcode/shared";
import { AlertCircle, RefreshCw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { toast } from "@/components/ui/toast.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { useDesktopAssistant } from "@/features/desktop-assistant/useDesktopAssistant.js";

export interface WorkspaceSidebarDesktopAssistantProps {
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
  activeTaskId?: string | null;
  onOpenSettings?: () => void;
}

export function WorkspaceSidebarDesktopAssistant({
  workspacePath,
  workspaceIdentity,
  workspaceRemoteSessionId,
  activeTaskId,
  onOpenSettings,
}: WorkspaceSidebarDesktopAssistantProps) {
  const { intl } = useLCodeIntl();
  const platform = usePlatform();
  const assistant = useDesktopAssistant(platform);
  const [popoverOpen, setPopoverOpen] = useState(false);

  // 隐藏入口偏好仅关闭侧栏图标；在「设置 → 桌面助手」仍可重新显示。
  if (!assistant.preferences.showSidebarEntry) {
    return null;
  }

  const isRemote =
    Boolean(workspaceRemoteSessionId) ||
    Boolean(workspaceIdentity?.trim() && isRemoteWorkspaceIdentity(workspaceIdentity.trim()));
  const componentState = assistant.snapshot?.component.state ?? "missing";
  const isRunning = assistant.snapshot?.status === "running";
  const isDisabled = !assistant.preferences.enabled;

  const tooltip = isRemote
    ? intl.formatMessage({ id: "desktopAssistant.sidebar.tooltip.remoteOnlyLocal" })
    : isRunning
      ? intl.formatMessage({ id: "desktopAssistant.sidebar.tooltip.running" })
      : componentState === "missing" || componentState === "incompatible"
        ? intl.formatMessage({ id: "desktopAssistant.sidebar.tooltip.missing" })
        : intl.formatMessage({ id: "desktopAssistant.sidebar.tooltip.ready" });

  const handleClick = async () => {
    if (isRemote || isDisabled) {
      setPopoverOpen(true);
      return;
    }
    if (!assistant.supported) {
      setPopoverOpen(true);
      return;
    }
    const result = await assistant.openAssistant({
      ...(workspacePath ? { workspacePath } : {}),
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(activeTaskId ? { sessionId: activeTaskId } : {}),
    });
    if (result.ok) {
      setPopoverOpen(false);
      toast(
        intl.formatMessage({
          id: result.reused ? "desktopAssistant.toast.rebound" : "desktopAssistant.toast.opened",
        }),
      );
      return;
    }
    if (
      result.errorCode === "component_missing" ||
      result.errorCode === "component_incompatible" ||
      result.errorCode === "disabled" ||
      result.errorCode === "local_only"
    ) {
      setPopoverOpen(true);
      return;
    }
    toast(
      intl.formatMessage(
        { id: "desktopAssistant.toast.launchFailed" },
        { error: result.errorMessage ?? result.errorCode ?? "unknown" },
      ),
      { variant: "warning" },
    );
  };

  const statusDescriptionId = isRemote
    ? "desktopAssistant.sidebar.popover.remoteDesc"
    : isDisabled
      ? "desktopAssistant.sidebar.popover.disabledDesc"
      : componentState === "incompatible"
        ? "desktopAssistant.sidebar.popover.incompatibleDesc"
        : "desktopAssistant.sidebar.popover.missingDesc";

  return (
    <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
      <ControlHintTooltip title={tooltip}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            className="relative"
            data-testid={TID_FOOTER_DESKTOP_ASSISTANT_BUTTON}
            aria-label={tooltip}
            disabled={assistant.opening}
            onClick={(event) => {
              event.preventDefault();
              void handleClick();
            }}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={cn(
                "size-4",
                isRunning
                  ? "text-success"
                  : isDisabled || isRemote
                    ? "text-foreground-subtle"
                    : "text-foreground",
              )}
            >
              {/* 与 LCode Dive 独立悬浮窗方案 D（幻彩珠光）保持统一的圆环 + 跃迁翼标识 */}
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7.5 15.5 15.8 12 14 8.5 15.8Z" />
            </svg>
            {isRunning ? (
              <span
                aria-hidden="true"
                data-testid="footer-desktop-assistant-running-dot"
                className="absolute top-1.5 right-1.5 size-2 rounded-full bg-success"
              />
            ) : null}
          </Button>
        </PopoverTrigger>
      </ControlHintTooltip>
      <PopoverContent side="top" align="start" className="w-[min(92vw,320px)] space-y-3 p-3">
        <div className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "desktopAssistant.sidebar.popover.title" })}
            </p>
            <p className="text-ui-sm leading-5 text-foreground-subtle">
              {intl.formatMessage({ id: statusDescriptionId })}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!isRemote && !isDisabled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={assistant.checkingComponent}
              onClick={() => void assistant.checkComponent()}
            >
              <RefreshCw
                className={cn("size-3.5", assistant.checkingComponent && "animate-spin")}
                aria-hidden="true"
              />
              <span>
                {intl.formatMessage({
                  id: assistant.checkingComponent
                    ? "settings.desktopAssistant.component.checking"
                    : "settings.desktopAssistant.component.recheck",
                })}
              </span>
            </Button>
          ) : null}
          {onOpenSettings ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPopoverOpen(false);
                onOpenSettings();
              }}
            >
              <Settings2 className="size-3.5" aria-hidden="true" />
              <span>
                {intl.formatMessage({ id: "desktopAssistant.sidebar.popover.openSettings" })}
              </span>
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
