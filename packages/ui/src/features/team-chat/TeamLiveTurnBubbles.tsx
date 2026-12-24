import type { TeamMember, TeamMemberLiveTurn, TeamRoom } from "@lcode/shared";
import { Spinner } from "@/components/ui/spinner.js";
import { MessageResponse } from "@/features/conversation/markdown-elements/message.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamToolActivity } from "./TeamToolActivity.js";
import { formatShortModelLabel, type TeamModelOption } from "./teamChatModels.js";

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`;
}

export function TeamLiveTurnBubbles({
  room,
  members,
  liveTurns,
  modelOptions,
}: {
  room: TeamRoom;
  members: readonly TeamMember[];
  liveTurns: readonly TeamMemberLiveTurn[];
  modelOptions: readonly TeamModelOption[];
}) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);

  const liveByMemberId = new Map(liveTurns.map((turn) => [turn.memberId, turn] as const));
  const activeItems: Array<{ member: TeamMember; turn: TeamMemberLiveTurn }> = [];
  for (const turn of liveTurns) {
    const member = members.find((m) => m.memberId === turn.memberId);
    if (member) activeItems.push({ member, turn });
  }
  // 首帧尚未收到 liveTurn 进度事件时，为已进入 working 状态的成员立即渲染占位气泡，避免白屏干等。
  for (const member of members) {
    if (member.status === "working" && !liveByMemberId.has(member.memberId)) {
      activeItems.push({
        member,
        turn: {
          memberId: member.memberId,
          phase:
            room.project?.isolation === "worktree" && !room.project.executionBindingId
              ? "preparing_worktree"
              : "thinking",
          text: "",
          activeTools: [],
          toolCount: 0,
          elapsedMs: 0,
          updatedAt: member.updatedAt,
        },
      });
    }
  }

  if (activeItems.length === 0) return null;

  const statusTextFor = (turn: TeamMemberLiveTurn): string => {
    switch (turn.phase) {
      case "preparing_worktree":
        return t("teamChat.room.livePreparingWorktree");
      case "initializing":
        return t("teamChat.room.liveInitializing");
      case "running_tools":
        return t("teamChat.room.liveRunningTools", {
          tools: turn.activeTools.join(", ") || "tool",
        });
      case "streaming":
        return t("teamChat.room.liveStreaming");
      default:
        return t("teamChat.room.liveThinking");
    }
  };

  return (
    <>
      {activeItems.map(({ member, turn }) => (
        <div
          key={`live-${member.memberId}`}
          data-testid={`team-live-turn-${member.roleName}`}
          data-live-phase={turn.phase}
          className="flex items-start gap-2.5"
        >
          <TeamMemberAvatar
            avatar={member.avatar}
            color={member.color}
            roleName={member.roleName}
            status={member.status}
            size="md"
            className="mt-0.5"
          />
          <div className="min-w-0 max-w-[88%] flex-1">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <span className="text-ui-sm font-semibold text-foreground">{member.displayName}</span>
              {member.isAdmin ? (
                <span className="rounded-md bg-amber-500/14 px-1.5 py-px text-[10px] font-medium text-amber-800 dark:text-amber-300">
                  {t("teamChat.builder.adminBadge")}
                </span>
              ) : null}
              {member.modelSelection ? (
                <span className="rounded bg-surface-subtle px-1.5 py-0.25 text-ui-xs text-foreground-muted">
                  {formatShortModelLabel(
                    member.modelSelection,
                    modelOptions,
                    member.modelSelection.modelId,
                  )}
                </span>
              ) : null}
              <span className="inline-flex min-w-0 items-center gap-1 text-ui-xs text-foreground-muted">
                <Spinner className="size-3 shrink-0" />
                <span className="[overflow-wrap:anywhere]">{statusTextFor(turn)}</span>
                {turn.elapsedMs >= 1000 ? (
                  <span className="tabular-nums opacity-80">{formatElapsed(turn.elapsedMs)}</span>
                ) : null}
              </span>
            </div>

            {member.activeTaskSummary ? (
              <p className="mb-1 line-clamp-2 text-ui-sm text-foreground [overflow-wrap:anywhere]">
                {member.activeTaskSummary}
              </p>
            ) : null}
            {turn.text ? (
              <div className="rounded-2xl rounded-tl-sm border border-border/80 bg-surface-subtle/50 px-3.5 py-2.5 text-ui-base text-foreground break-words">
                <MessageResponse
                  streaming
                  renderLCodeFileCitations={false}
                  workspacePath={room.project?.workspacePath}
                  workspaceIdentity={room.project?.workspaceIdentity}
                  workspaceRemoteSessionId={room.project?.remoteSessionId}
                  className="text-ui-base leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
                >
                  {turn.text}
                </MessageResponse>
              </div>
            ) : null}
            {/* 工具通常在下一次模型思考前已结束，摘要必须独立于正文和当前阶段。 */}
            <TeamToolActivity summary={turn} />
          </div>
        </div>
      ))}
    </>
  );
}
