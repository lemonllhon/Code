import {
  DesktopCommandIds,
  TID_FEEDBACK_MENU_UNREAD_BADGE,
  TID_FEEDBACK_MY_FEEDBACK_UNREAD_DOT,
  TID_WORKSPACE_HELP_MENU_MY_FEEDBACK,
  TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER,
  TID_WORKSPACE_HELP_MENU_TRIGGER,
  TID_WORKSPACE_HELP_MENU_UNREAD_DOT,
} from "@lcode/shared";
import {
  ActivityIcon,
  CircleHelpIcon,
  InboxIcon,
  InfoIcon,
  LightbulbIcon,
  RefreshCwIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { cn } from "@/shared/lib/utils.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useDesktopUpdateMenu } from "@/features/app-shell/hooks/useDesktopUpdateMenu.js";
import { FeedbackNotificationDot } from "@/features/feedback/FeedbackBadges.js";
import { useFeedbackStore } from "@/features/feedback/feedbackStore.js";
import { usePlatform } from "@/shared/hooks/usePlatform.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function WorkspaceHelpMenuButton({
  className,
  isDesktop = false,
}: {
  className?: string;
  /**
   * 是否桌面端。由挂载处注入而不是在组件内嗅探：Web 的 IPlatformService 桩同样实现了
   * executeDesktopCommand（no-op），拿它判定会让 Web 端出现一个点了没反应的「资源管理器」。
   */
  isDesktop?: boolean;
}) {
  const { intl } = useLCodeIntl();
  const platform = usePlatform();
  const updateMenu = useDesktopUpdateMenu(isDesktop);
  const openSubmit = useFeedbackStore((state) => state.openSubmit);
  const openTickets = useFeedbackStore((state) => state.openTickets);
  const unreadSummary = useFeedbackStore((state) => state.unreadSummary);
  const requestUnreadSync = useFeedbackStore((state) => state.requestUnreadSync);
  const unreadCount = unreadSummary.unreadCount;
  const hasUnread = unreadCount > 0;
  const helpMenuLabel = hasUnread
    ? intl.formatMessage(
        { id: "workspaceHeader.help.menuWithUnread" },
        { count: String(unreadCount) },
      )
    : intl.formatMessage({ id: "workspaceHeader.help.menu" });
  const unreadMenuLabelId =
    unreadCount === 1 && unreadSummary.latestUnreadReason === "reply"
      ? "feedback.menu.unreadReply"
      : unreadCount === 1 && unreadSummary.latestUnreadReason === "status"
        ? "feedback.menu.unreadStatus"
        : "feedback.menu.unreadGeneric";

  const handleOpenResourceManager = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.OpenResourceManager);
  };

  const handleShowAbout = () => {
    void platform.executeDesktopCommand(DesktopCommandIds.ShowAbout);
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          requestUnreadSync();
        }
      }}
    >
      <ControlHintTooltip title={helpMenuLabel} side="bottom">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-md"
            // Settings 页会把帮助按钮绝对定位在 Electron 顶部拖拽区上方。
            // 只依赖外层容器 no-drag 时，真实 trigger 仍可能被标题栏 drag 区吞掉点击。
            className={cn(
              "relative text-foreground hover:bg-hover hover:text-foreground [app-region:no-drag]",
              className,
            )}
            aria-label={helpMenuLabel}
            data-testid={TID_WORKSPACE_HELP_MENU_TRIGGER}
          >
            <CircleHelpIcon className="size-4" />
            {hasUnread ? (
              <FeedbackNotificationDot
                data-testid={TID_WORKSPACE_HELP_MENU_UNREAD_DOT}
                className="-bottom-0.5 left-1/2 -translate-x-1/2"
              />
            ) : null}
          </Button>
        </DropdownMenuTrigger>
      </ControlHintTooltip>
      <DropdownMenuContent align="end" className="min-w-0 w-max">
        <DropdownMenuItem
          data-testid="workspace-help-menu-suggestion"
          onSelect={() => openSubmit({ type: "feature" })}
          className="pr-6"
        >
          <LightbulbIcon className="size-4" />
          {intl.formatMessage({ id: "feedback.suggestion.title" })}
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid={TID_WORKSPACE_HELP_MENU_MY_FEEDBACK}
          onSelect={() => openTickets()}
          className={hasUnread ? "pr-2.5" : "pr-6"}
        >
          <span className="relative inline-flex shrink-0 items-center justify-center">
            <InboxIcon className="size-4" />
            {hasUnread ? (
              <FeedbackNotificationDot
                data-testid={TID_FEEDBACK_MY_FEEDBACK_UNREAD_DOT}
                className="-bottom-1 left-1/2 -translate-x-1/2"
                ringClassName="ring-menu"
                size="sm"
              />
            ) : null}
          </span>
          <span className="whitespace-nowrap">
            {intl.formatMessage({ id: "feedback.center.ticketsTitle" })}
          </span>
          {hasUnread ? (
            <span
              data-testid={TID_FEEDBACK_MENU_UNREAD_BADGE}
              className="ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-ui-xs font-medium text-emerald-700 dark:text-emerald-300"
            >
              <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
              {intl.formatMessage({ id: unreadMenuLabelId }, { count: String(unreadCount) })}
            </span>
          ) : null}
        </DropdownMenuItem>
        {/* Windows/Linux 没有原生菜单栏，自绘标题栏箭头菜单也已下线，
            资源管理器只能从这里进；Web 端没有该窗口，不渲染。 */}
        {isDesktop ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid={TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER}
              onSelect={handleOpenResourceManager}
              className="pr-6"
            >
              <ActivityIcon className="size-4" />
              {intl.formatMessage({ id: "titleBar.menu.help.resourceManager" })}
            </DropdownMenuItem>
            {updateMenu.visible ? (
              <DropdownMenuItem
                disabled={updateMenu.disabled}
                onSelect={updateMenu.checkForUpdates}
                className="pr-6"
              >
                <RefreshCwIcon className="size-4" />
                {updateMenu.labelId === "desktopMenu.help.restartToUpdate" ? (
                  <>
                    <span className="whitespace-nowrap">
                      {intl.formatMessage({ id: "desktopMenu.help.restartUpdateAction" })}
                    </span>
                    <Badge
                      variant="secondary"
                      className="h-4 px-1.5 py-0 bg-success/10 text-success"
                    >
                      {updateMenu.labelValues?.version}
                    </Badge>
                  </>
                ) : (
                  intl.formatMessage({ id: updateMenu.labelId }, updateMenu.labelValues)
                )}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={handleShowAbout} className="pr-6">
              <InfoIcon className="size-4" />
              {intl.formatMessage({ id: "titleBar.menu.help.about" })}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
