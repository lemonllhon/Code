import { createContext, useContext, useMemo, type MouseEvent, type ReactNode } from "react";
import { Users } from "lucide-react";
import type { TeamRoomSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useFeedbackStore } from "@/features/feedback/feedbackStore.js";
import { buildTeamChatFeedbackDraft } from "@/features/feedback/model/teamChatFeedbackDraft.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { ControlHintTooltip } from "@/shared/components/ControlHintTooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useTeamChatUiIntentStore } from "./teamChatUiIntentStore.js";
import {
  useOptionalTeamChatService,
  useTeamBindingChange,
  useTeamChatSummaryList,
  useTeamRoomArchive,
} from "./useTeamChat.js";
import { TeamSidebarRoomItem, type TeamSidebarRoomActions } from "./TeamSidebarRoomItem.js";
import { useTeamRoomDeletion } from "./useTeamRoomDeletion.js";

interface TeamChatSidebarContextValue extends TeamSidebarRoomActions {
  readonly rooms: readonly TeamRoomSummary[];
  readonly attentionCount: number;
  readonly activeRoomId: string | null;
  readonly createGroupForProject: (workspaceKey: string) => void;
}

const TeamChatSidebarContext = createContext<TeamChatSidebarContextValue | null>(null);

export function useOptionalTeamChatSidebarContext(): TeamChatSidebarContextValue | null {
  return useContext(TeamChatSidebarContext);
}

export function TeamChatSidebarProvider({
  activeRoomId,
  onOpenTeamChat,
  children,
}: {
  activeRoomId: string | null;
  onOpenTeamChat?: (roomId?: string) => void;
  children: ReactNode;
}) {
  const service = useOptionalTeamChatService();
  const { intl } = useLCodeIntl();
  const feedbackAvailable = Boolean(useBaseWorkspaceServices().feedbackService);
  const openSubmit = useFeedbackStore((state) => state.openSubmit);
  const commitBindingChange = useTeamBindingChange();
  const setArchived = useTeamRoomArchive(service);
  const { rooms, attentionCount, refresh } = useTeamChatSummaryList();
  const requestBuilderForProject = useTeamChatUiIntentStore((s) => s.requestBuilderForProject);
  const { requestDelete, dialog } = useTeamRoomDeletion(service, (roomId) => {
    if (activeRoomId === roomId) onOpenTeamChat?.();
    void refresh();
  });

  const value = useMemo<TeamChatSidebarContextValue>(
    () => ({
      rooms,
      attentionCount,
      activeRoomId,
      openRoom: (roomId) => onOpenTeamChat?.(roomId),
      createGroupForProject: (workspaceKey) => {
        requestBuilderForProject(workspaceKey);
        onOpenTeamChat?.();
      },
      renameRoom: async (roomId, name) => {
        if (!service) return;
        await service.mutateRoom({ kind: "rename", roomId, name });
        await refresh();
      },
      stopAllMembers: async (roomId) => {
        if (!service) return;
        await service.controlRoom({ action: "stopAll", roomId });
        await refresh();
      },
      unbindProject: async (roomId) => {
        if (!service) return;
        await commitBindingChange(
          service.mutateRoom({ kind: "bindProject", roomId, project: null }),
        );
        await refresh();
      },
      archiveRoom: async (roomId) => {
        if (!(await setArchived(roomId, true))) return;
        if (activeRoomId === roomId) onOpenTeamChat?.();
        await refresh();
      },
      deleteRoom: requestDelete,
      // 右键目标不一定是正在查看的群，不切换会话，也不读取群消息。
      feedbackRoom: feedbackAvailable
        ? (item) =>
            openSubmit(
              buildTeamChatFeedbackDraft(item, (id, values) => intl.formatMessage({ id }, values)),
            )
        : undefined,
    }),
    [
      activeRoomId,
      attentionCount,
      commitBindingChange,
      feedbackAvailable,
      intl,
      openSubmit,
      onOpenTeamChat,
      refresh,
      requestBuilderForProject,
      requestDelete,
      rooms,
      service,
      setArchived,
    ],
  );

  return (
    <TeamChatSidebarContext.Provider value={value}>
      {children}
      {dialog}
    </TeamChatSidebarContext.Provider>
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
  if (!ctx) return null;

  const projectRooms = ctx.rooms.filter((item) => item.room.project?.workspaceKey === workspaceKey);
  if (projectRooms.length === 0) return null;

  return (
    <div
      data-testid={`project-team-rooms-${workspaceKey}`}
      className="mb-1 flex flex-col gap-0.5 py-0.5"
    >
      {projectRooms.map((item) => (
        <TeamSidebarRoomItem
          key={item.room.roomId}
          item={item}
          active={ctx.activeRoomId === item.room.roomId}
          testId={`project-sidebar-team-room-${item.room.roomId}`}
          actions={ctx}
        />
      ))}
    </div>
  );
}
