import { createContext, useContext, useMemo, type MouseEvent, type ReactNode } from "react";
import { Users } from "lucide-react";
import type { TeamRoomSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamChatAvatarMosaic } from "./TeamChatAvatarMosaic.js";
import { useTeamChatUiIntentStore } from "./teamChatUiIntentStore.js";
import { useTeamChatSummaryList } from "./useTeamChat.js";

interface TeamChatSidebarContextValue {
  readonly rooms: readonly TeamRoomSummary[];
  readonly activeRoomId: string | null;
  readonly openRoom: (roomId: string) => void;
  readonly createGroupForProject: (workspaceKey: string) => void;
}

const TeamChatSidebarContext = createContext<TeamChatSidebarContextValue | null>(null);

export function TeamChatSidebarProvider({
  activeRoomId,
  onOpenTeamChat,
  children,
}: {
  activeRoomId: string | null;
  onOpenTeamChat?: (roomId?: string) => void;
  children: ReactNode;
}) {
  const { rooms } = useTeamChatSummaryList();
  const requestBuilderForProject = useTeamChatUiIntentStore((s) => s.requestBuilderForProject);

  const value = useMemo<TeamChatSidebarContextValue>(
    () => ({
      rooms,
      activeRoomId,
      openRoom: (roomId) => onOpenTeamChat?.(roomId),
      createGroupForProject: (workspaceKey) => {
        requestBuilderForProject(workspaceKey);
        onOpenTeamChat?.();
      },
    }),
    [activeRoomId, onOpenTeamChat, requestBuilderForProject, rooms],
  );

  return (
    <TeamChatSidebarContext.Provider value={value}>{children}</TeamChatSidebarContext.Provider>
  );
}

export function ProjectTeamGroupQuickButton({
  workspaceKey,
  disabled,
  onMouseDown,
}: {
  workspaceKey: string;
  disabled?: boolean;
  onMouseDown?: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const ctx = useContext(TeamChatSidebarContext);
  const { intl } = useLCodeIntl();
  if (!ctx) return null;

  return (
    <ControlHintTooltip title={intl.formatMessage({ id: "teamChat.sidebar.projectNewGroup" })}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-testid={`project-new-team-group-${workspaceKey}`}
        className="shrink-0 text-foreground-subtle hover:bg-surface-hover hover:text-foreground"
        onMouseDown={onMouseDown}
        onClick={(event) => {
          event.stopPropagation();
          ctx.createGroupForProject(workspaceKey);
        }}
        disabled={disabled}
        aria-label={intl.formatMessage({ id: "teamChat.sidebar.projectNewGroup" })}
      >
        <Users className="h-3.5 w-3.5" />
      </Button>
    </ControlHintTooltip>
  );
}

export function ProjectTeamRoomsList({ workspaceKey }: { workspaceKey: string }) {
  const ctx = useContext(TeamChatSidebarContext);
  const { intl } = useLCodeIntl();
  if (!ctx) return null;

  const projectRooms = ctx.rooms.filter((item) => item.room.project?.workspaceKey === workspaceKey);
  if (projectRooms.length === 0) return null;

  return (
    <div
      data-testid={`project-team-rooms-${workspaceKey}`}
      className="mb-1 flex flex-col gap-0.5 py-0.5"
    >
      {projectRooms.map((item) => {
        const { room, members, pendingApprovalCount, rateLimitedMemberCount } = item;
        const isPaused = room.status === "paused_rate_limit" || rateLimitedMemberCount > 0;
        const hasApproval = pendingApprovalCount > 0;
        return (
          <button
            key={room.roomId}
            type="button"
            data-testid={`project-sidebar-team-room-${room.roomId}`}
            onClick={() => ctx.openRoom(room.roomId)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover",
              ctx.activeRoomId === room.roomId && "bg-selected",
            )}
          >
            <TeamChatAvatarMosaic members={members} size="sm" />
            <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-foreground">
              {room.name}
            </span>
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
  );
}
