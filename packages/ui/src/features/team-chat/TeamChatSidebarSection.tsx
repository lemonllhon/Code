import { Users } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamChatAvatarMosaic } from "./TeamChatAvatarMosaic.js";
import { useTeamChatSummaryList } from "./useTeamChat.js";

export function TeamChatSidebarNavButton({
  active,
  onOpenTeamChat,
}: {
  active: boolean;
  onOpenTeamChat?: (roomId?: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const { attentionCount } = useTeamChatSummaryList();
  return (
    <Button
      variant="ghost"
      onClick={() => onOpenTeamChat?.()}
      data-icon="inline-start"
      data-testid="team-chat-sidebar-open"
      size="lg"
      aria-pressed={active}
      className={cn(
        "w-full justify-start gap-2 text-foreground hover:bg-surface-hover hover:text-foreground",
        active && "bg-selected",
      )}
    >
      <Users className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-left">
        {intl.formatMessage({ id: "teamChat.nav.title" })}
      </span>
      {attentionCount > 0 ? (
        <span
          data-testid="team-chat-sidebar-attention-badge"
          className="ml-auto shrink-0 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-ui-xs font-medium text-amber-800 dark:text-amber-200"
        >
          {intl.formatMessage({ id: "teamChat.nav.badgeAttention" }, { count: attentionCount })}
        </span>
      ) : null}
    </Button>
  );
}

export function TeamChatSidebarRoomsStrip({
  activeRoomId,
  onOpenRoom,
}: {
  activeRoomId?: string | null;
  onOpenRoom?: (roomId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const { rooms } = useTeamChatSummaryList();
  // 项目绑定群已直接内嵌在下方各自项目行内；顶部精简区仅展示未绑项目的自由群，避免重复占地。
  const freeRooms = rooms.filter((item) => !item.room.project);
  if (freeRooms.length === 0) return null;

  return (
    <div data-testid="team-chat-sidebar-rooms" className="border-b border-border/60 px-2 pb-2 pt-1">
      <div className="mb-1 flex items-center justify-between px-2 text-ui-xs font-medium text-foreground-subtlest">
        <span>{intl.formatMessage({ id: "teamChat.sidebar.freeGroupsSection" })}</span>
        <span>{freeRooms.length}</span>
      </div>
      <div className="flex flex-col gap-0.5">
        {freeRooms.slice(0, 5).map((item) => {
          const { room, members, pendingApprovalCount, rateLimitedMemberCount } = item;
          const isPaused = room.status === "paused_rate_limit" || rateLimitedMemberCount > 0;
          const hasApproval = pendingApprovalCount > 0;
          return (
            <button
              key={room.roomId}
              type="button"
              data-testid={`sidebar-team-room-${room.roomId}`}
              onClick={() => onOpenRoom?.(room.roomId)}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover",
                activeRoomId === room.roomId && "bg-selected",
              )}
            >
              <TeamChatAvatarMosaic members={members} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-ui-xs font-medium text-foreground">{room.name}</div>
                <div className="truncate text-ui-xs text-foreground-subtlest">
                  {room.project
                    ? (room.project.projectLabel ?? room.project.workspacePath)
                    : intl.formatMessage({ id: "teamChat.nav.freeGroupTag" })}
                </div>
              </div>
              {isPaused ? (
                <span className="shrink-0 rounded bg-amber-500/20 px-1 py-0.5 text-ui-xs text-amber-700 dark:text-amber-300">
                  {intl.formatMessage({ id: "teamChat.nav.pausedTag" })}
                </span>
              ) : hasApproval ? (
                <span className="shrink-0 rounded bg-red-500/15 px-1 py-0.5 text-ui-xs text-red-600 dark:text-red-400">
                  {intl.formatMessage({ id: "teamChat.nav.approvalTag" })}
                </span>
              ) : room.project?.isolation === "worktree" ? (
                <span className="shrink-0 rounded bg-surface-subtle px-1 py-0.5 text-ui-xs text-foreground-muted">
                  {intl.formatMessage({ id: "teamChat.nav.worktreeTag" })}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
