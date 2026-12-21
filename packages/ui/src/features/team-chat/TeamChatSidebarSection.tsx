import { Users } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { useOptionalTeamChatSidebarContext } from "./TeamChatSidebarContext.js";
import { TeamSidebarRoomItem } from "./TeamSidebarRoomItem.js";
import { useTeamChatSummaryList } from "./useTeamChat.js";

export function TeamChatSidebarNavButton({
  active,
  onOpenTeamChat,
}: {
  active: boolean;
  onOpenTeamChat?: (roomId?: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const ctx = useOptionalTeamChatSidebarContext();
  const fallback = useTeamChatSummaryList(undefined, { enabled: !ctx });
  const attentionCount = ctx ? ctx.attentionCount : fallback.attentionCount;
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
  const ctx = useOptionalTeamChatSidebarContext();
  if (!ctx) return null;
  // 项目绑定群已直接内嵌在下方各自项目行内；顶部精简区仅展示未绑项目的自由群，避免重复占地。
  const freeRooms = ctx.rooms.filter((item) => !item.room.project);
  if (freeRooms.length === 0) return null;

  const actions = onOpenRoom ? { ...ctx, openRoom: onOpenRoom } : ctx;

  return (
    <div data-testid="team-chat-sidebar-rooms" className="border-b border-border/60 px-2 pb-2 pt-1">
      <div className="mb-1 flex items-center justify-between px-2 text-ui-xs font-medium text-foreground-subtlest">
        <span>{intl.formatMessage({ id: "teamChat.sidebar.freeGroupsSection" })}</span>
        <span>{freeRooms.length}</span>
      </div>
      <div className="flex flex-col gap-0.5">
        {freeRooms.slice(0, 5).map((item) => (
          <TeamSidebarRoomItem
            key={item.room.roomId}
            item={item}
            active={(activeRoomId ?? ctx.activeRoomId) === item.room.roomId}
            testId={`sidebar-team-room-${item.room.roomId}`}
            subtitle={intl.formatMessage({ id: "teamChat.nav.freeGroupTag" })}
            actions={actions}
          />
        ))}
      </div>
    </div>
  );
}
