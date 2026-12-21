import { useEffect, useRef, useState } from "react";
import {
  Archive,
  FolderMinus,
  MessageSquare,
  MessageSquareWarning,
  Pencil,
  Square,
  Trash2,
} from "lucide-react";
import type { TeamRoomSummary } from "@lcode/shared";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamChatAvatarMosaic } from "./TeamChatAvatarMosaic.js";
import { teamCheckpointReason } from "./teamCheckpointView.js";

export interface TeamSidebarRoomActions {
  readonly openRoom: (roomId: string) => void;
  readonly renameRoom: (roomId: string, name: string) => Promise<void>;
  readonly stopAllMembers: (roomId: string) => Promise<void>;
  readonly unbindProject: (roomId: string) => Promise<void>;
  readonly archiveRoom: (roomId: string) => Promise<void>;
  readonly deleteRoom: (roomId: string) => void;
  readonly feedbackRoom?: (item: TeamRoomSummary) => void;
}

export function TeamSidebarRoomItem({
  item,
  active,
  testId,
  subtitle,
  actions,
}: {
  item: TeamRoomSummary;
  active: boolean;
  testId: string;
  subtitle?: string;
  actions: TeamSidebarRoomActions;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const { room, members, pendingApprovalCount } = item;
  const isPaused = Boolean(teamCheckpointReason(room, members));
  const hasApproval = pendingApprovalCount > 0;
  const isRunning =
    room.status === "running" || members.some((member) => member.status === "working");
  const statusTone = room.deletionPending
    ? "paused"
    : hasApproval
      ? "approval"
      : isPaused
        ? "paused"
        : isRunning
          ? "running"
          : "idle";

  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(room.name);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const afterMenuClose = useRef<"rename" | "feedback" | null>(null);

  useEffect(() => {
    if (!renaming) return;
    setRenameDraft(room.name);
    const id = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [renaming, room.name]);

  const commitRename = async () => {
    const trimmed = renameDraft.trim();
    setRenaming(false);
    if (room.deletionPending || !trimmed || trimmed === room.name) return;
    await actions.renameRoom(room.roomId, trimmed);
  };

  if (renaming && !room.deletionPending) {
    return (
      <div className="flex w-full items-center gap-2 rounded-md bg-selected px-2 py-1">
        <TeamChatAvatarMosaic members={members} size="sm" statusTone={statusTone} />
        <input
          ref={inputRef}
          data-testid={`sidebar-team-room-rename-input-${room.roomId}`}
          value={renameDraft}
          placeholder={t("teamChat.sidebar.renamePlaceholder")}
          onChange={(e) => setRenameDraft(e.target.value)}
          onBlur={() => void commitRename()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setRenaming(false);
            }
          }}
          className="h-6 min-w-0 flex-1 rounded border border-border bg-background px-1.5 text-ui-xs text-foreground outline-none focus:border-primary"
        />
      </div>
    );
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          onClick={() => actions.openRoom(room.roomId)}
          className={cn(
            "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover",
            active && "bg-selected",
          )}
        >
          <TeamChatAvatarMosaic members={members} size="sm" statusTone={statusTone} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-ui-xs font-medium text-foreground">{room.name}</div>
            {subtitle ? (
              <div className="truncate text-ui-xs text-foreground-subtlest">{subtitle}</div>
            ) : null}
          </div>
          {room.deletionPending ? (
            <span className="shrink-0 rounded-md bg-warning/20 px-1.5 py-0.5 text-ui-xs text-foreground">
              {t("teamChat.delete.pending")}
            </span>
          ) : isPaused ? (
            <span className="shrink-0 rounded bg-amber-500/20 px-1 py-0.5 text-ui-xs text-amber-700 dark:text-amber-300">
              {t("teamChat.nav.pausedTag")}
            </span>
          ) : hasApproval ? (
            <span className="shrink-0 rounded bg-red-500/15 px-1 py-0.5 text-ui-xs text-red-600 dark:text-red-400">
              {t("teamChat.nav.approvalTag")}
            </span>
          ) : room.project?.isolation === "worktree" ? (
            <span className="shrink-0 rounded bg-surface-subtle px-1 py-0.5 text-ui-xs text-foreground-muted">
              {t("teamChat.nav.worktreeTag")}
            </span>
          ) : null}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent
        className="w-48"
        onCloseAutoFocus={(event) => {
          // 等菜单释放焦点再打开反馈表单或重命名，避免焦点被抢回群聊行。
          const action = afterMenuClose.current;
          afterMenuClose.current = null;
          if (!action) return;
          event.preventDefault();
          if (action === "feedback") actions.feedbackRoom?.(item);
          else setRenaming(true);
        }}
      >
        <ContextMenuItem onSelect={() => actions.openRoom(room.roomId)}>
          <MessageSquare className="mr-2 size-3.5" />
          {t("teamChat.sidebar.ctxOpen")}
        </ContextMenuItem>
        {!room.deletionPending ? (
          <>
            <ContextMenuItem
              data-testid={`sidebar-team-room-ctx-rename-${room.roomId}`}
              onSelect={() => {
                afterMenuClose.current = "rename";
              }}
            >
              <Pencil className="mr-2 size-3.5" />
              {t("teamChat.sidebar.ctxRename")}
            </ContextMenuItem>
            {isRunning ? (
              <ContextMenuItem onSelect={() => void actions.stopAllMembers(room.roomId)}>
                <Square className="mr-2 size-3.5" />
                {t("teamChat.sidebar.ctxStopAll")}
              </ContextMenuItem>
            ) : null}
            {room.project ? (
              <ContextMenuItem
                disabled={isRunning || hasApproval}
                onSelect={() => void actions.unbindProject(room.roomId)}
              >
                <FolderMinus className="mr-2 size-3.5" />
                {t("teamChat.sidebar.ctxUnbindProject")}
              </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => void actions.archiveRoom(room.roomId)}>
              <Archive className="mr-2 size-3.5" />
              {t("teamChat.sidebar.ctxArchive")}
            </ContextMenuItem>
          </>
        ) : null}
        <ContextMenuItem
          data-testid={`sidebar-team-room-ctx-delete-${room.roomId}`}
          variant="destructive"
          onSelect={() => actions.deleteRoom(room.roomId)}
        >
          <Trash2 className="mr-2 size-3.5" />
          {t(room.deletionPending ? "teamChat.delete.resume" : "teamChat.sidebar.ctxDelete")}
        </ContextMenuItem>
        {actions.feedbackRoom ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              data-testid={`sidebar-team-room-ctx-feedback-${room.roomId}`}
              onSelect={() => {
                afterMenuClose.current = "feedback";
              }}
            >
              <MessageSquareWarning className="mr-2 size-3.5" />
              {t("taskList.feedback")}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
