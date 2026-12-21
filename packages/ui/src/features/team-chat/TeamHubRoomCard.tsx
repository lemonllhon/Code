import {
  AlertTriangle,
  ArrowRight,
  FolderGit2,
  GitBranch,
  Globe,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { TeamRoomSummary } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { TeamChatAvatarMosaic, TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { checkpointTitles, teamCheckpointReason } from "./teamCheckpointView.js";

export function TeamHubRoomCard({
  summary,
  onOpenRoom,
  onDeleteRoom,
}: {
  summary: TeamRoomSummary;
  onOpenRoom: (roomId: string) => void;
  onDeleteRoom: (roomId: string) => void;
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string) => intl.formatMessage({ id });
  const { room, members, pendingApprovalCount, lastMessagePreview } = summary;
  const reason = teamCheckpointReason(room, members);
  const hasApproval = pendingApprovalCount > 0;

  return (
    <div
      data-testid={`team-room-card-${room.roomId}`}
      className={cn(
        "flex flex-col justify-between gap-3 rounded-xl border p-4 transition-colors",
        reason
          ? "border-warning/60 bg-warning/5"
          : "border-border bg-background hover:bg-surface-hover/40",
      )}
    >
      <div className="flex items-start gap-3">
        <TeamChatAvatarMosaic members={members} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="truncate text-ui-base font-semibold text-foreground">{room.name}</h3>
            <button
              type="button"
              aria-label={t("teamChat.hub.deleteRoom")}
              onClick={() => onDeleteRoom(room.roomId)}
              className="rounded p-1 text-foreground-subtlest hover:bg-surface-hover hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
            </button>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-muted">
            {room.project ? (
              <span className="inline-flex items-center gap-1 rounded bg-surface-subtle px-1.5 py-0.5">
                {room.project.isolation === "worktree" ? (
                  <GitBranch className="size-3" />
                ) : (
                  <FolderGit2 className="size-3" />
                )}
                {room.project.projectLabel ?? room.project.workspacePath}
                {room.project.isolation === "worktree" ? ` · ${t("teamChat.nav.worktreeTag")}` : ""}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded bg-surface-subtle px-1.5 py-0.5">
                <Globe className="size-3" />
                {t("teamChat.nav.freeGroupTag")}
              </span>
            )}
            {reason ? (
              <span className="inline-flex items-center gap-1 rounded bg-warning/20 px-1.5 py-0.5 font-medium text-foreground">
                <AlertTriangle className="size-3 shrink-0" />
                {t(checkpointTitles[reason])}
              </span>
            ) : null}
            {hasApproval ? (
              <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 font-medium text-red-600 dark:text-red-400">
                <ShieldAlert className="size-3" />
                {t("teamChat.nav.approvalTag")} ({pendingApprovalCount})
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {lastMessagePreview ? (
        <p className="line-clamp-2 text-ui-caption text-foreground-muted">{lastMessagePreview}</p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex flex-wrap gap-1">
          {members.map((m) => (
            <span
              key={m.memberId}
              className="inline-flex items-center gap-1 rounded-full bg-surface-subtle px-2 py-0.5 text-ui-xs text-foreground"
            >
              <TeamMemberAvatar avatar={m.avatar} color={m.color} size="xs" />
              <span>{m.displayName}</span>
            </span>
          ))}
        </div>
        <Button
          size="sm"
          variant={reason ? "default" : "secondary"}
          data-testid={`team-room-enter-${room.roomId}`}
          onClick={() => onOpenRoom(room.roomId)}
          className="shrink-0 gap-1"
        >
          {reason ? (
            <>
              <RefreshCw className="size-3.5" />
              {t("teamChat.hub.resumeNow")}
            </>
          ) : (
            <>
              {t("teamChat.hub.enterRoom")}
              <ArrowRight className="size-3.5" />
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
