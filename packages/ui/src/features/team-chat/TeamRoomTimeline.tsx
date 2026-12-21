import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileText,
  RefreshCw,
  Wrench,
} from "lucide-react";
import type {
  TeamApproval,
  TeamMember,
  TeamMemberLiveTurn,
  TeamMessage,
  TeamRoom,
  TeamRoomControlInput,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { MessageResponse } from "@/features/conversation/markdown-elements/message.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamApprovalCards } from "./TeamApprovalCards.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { TeamLiveTurnBubbles } from "./TeamLiveTurnBubbles.js";
import {
  checkpointAction,
  checkpointTitles,
  teamMemberIssue,
  type TeamCheckpointView,
} from "./teamCheckpointView.js";
import {
  decodeModelSelectionKey,
  formatFriendlySenderModel,
  type TeamModelOption,
} from "./teamChatModels.js";

export interface TeamRoomTimelineProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  messages: readonly TeamMessage[];
  checkpoint: TeamCheckpointView;
  approvals: readonly TeamApproval[];
  liveTurns?: readonly TeamMemberLiveTurn[];
  modelOptions: readonly TeamModelOption[];
  onControl: (control: TeamRoomControlInput) => Promise<void>;
}

function renderMessageTextWithMentions(text: string): ReactNode {
  const parts = text.split(/(@[\p{L}\p{N}_.-]{1,32})/gu);
  return parts.map((part, idx) =>
    part.startsWith("@") && part.length > 1 ? (
      <span
        key={idx}
        className="mx-0.5 inline-flex items-center rounded bg-primary/15 px-1 py-0.25 font-medium text-primary"
      >
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function TeamRoomTimeline({
  room,
  members,
  messages,
  checkpoint,
  approvals,
  liveTurns = [],
  modelOptions,
  onControl,
}: TeamRoomTimelineProps) {
  const { intl } = useLCodeIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const [expandedToolsByMsg, setExpandedToolsByMsg] = useState<Record<string, boolean>>({});
  const [selectedReplacementKey, setSelectedReplacementKey] = useState<string>(
    modelOptions[0]?.key ?? "",
  );
  const [applyAllBlocked, setApplyAllBlocked] = useState(true);
  const [busyControl, setBusyControl] = useState(false);

  const memberById = new Map(members.map((m) => [m.memberId, m] as const));
  const switchTarget = modelOptions.length ? checkpoint?.switchTarget : undefined;
  const replacementKey =
    modelOptions.find((opt) => opt.key === selectedReplacementKey)?.key ??
    modelOptions[0]?.key ??
    "";
  const applyToAllBlocked = Boolean(checkpoint?.canSwitchAll && applyAllBlocked);
  // 换段后旧审批仍留在群历史里。只显示当前绑定，两边都没有会话 ID 时兼容旧回包。
  const pendingApprovals = approvals.filter((approval) => {
    const member = memberById.get(approval.memberId);
    return (
      approval.roomId === room.roomId &&
      approval.status === "pending" &&
      member &&
      member.boundSessionId === approval.childSessionId
    );
  });

  const handleResumeWithModel = async (useNewModel: boolean) => {
    if (busyControl || !checkpoint || checkpoint.busy) return;
    const replacement = useNewModel
      ? decodeModelSelectionKey(replacementKey, undefined, modelOptions)
      : undefined;
    if (useNewModel && (!replacement || !switchTarget)) return;
    await onControl({
      action: "resumeCheckpoint",
      roomId: room.roomId,
      ...(replacement && switchTarget
        ? { memberId: switchTarget.memberId, modelSelection: replacement, applyToAllBlocked }
        : {}),
    });
  };

  const handleApproval = async (
    approvalId: string,
    decision: "approve" | "approve_always" | "reject",
  ) => {
    if (busyControl) return;
    setBusyControl(true);
    try {
      await onControl({ action: "resolveApproval", roomId: room.roomId, approvalId, decision });
    } catch {
      // 宿主未确认交付时继续展示服务端的待批卡，不在本地推断审批成功。
      toast(t("teamChat.room.approvalDeliveryFailed"), { variant: "warning" });
    } finally {
      setBusyControl(false);
    }
  };

  return (
    <div
      data-testid="team-room-timeline"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-4 md:px-5"
    >
      {messages.map((msg) => {
        if (msg.senderType === "system") {
          return (
            <div
              key={msg.messageId}
              className="mx-auto max-w-2xl rounded-full bg-surface-subtle px-3 py-1 text-center text-ui-xs text-foreground-muted"
            >
              {msg.text}
            </div>
          );
        }

        if (msg.senderType === "user") {
          return (
            <div key={msg.messageId} className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-primary/15 px-3.5 py-2.5 text-ui-base text-foreground whitespace-pre-wrap break-words">
                {msg.attachments.length > 0 ? (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {msg.attachments.map((att) =>
                      att.isImage && att.previewDataUrl ? (
                        <img
                          key={att.id}
                          src={att.previewDataUrl}
                          alt={att.name}
                          className="h-16 w-16 rounded-md border border-border object-cover"
                        />
                      ) : (
                        <span
                          key={att.id}
                          className="inline-flex items-center gap-1 rounded bg-background/80 px-2 py-0.5 text-ui-xs text-foreground"
                        >
                          <FileText className="size-3" />
                          {att.name}
                        </span>
                      ),
                    )}
                  </div>
                ) : null}
                {renderMessageTextWithMentions(msg.text)}
              </div>
            </div>
          );
        }

        const senderMember = msg.senderMemberId ? memberById.get(msg.senderMemberId) : undefined;
        const toolsOpen = Boolean(expandedToolsByMsg[msg.messageId]);
        return (
          <div key={msg.messageId} className="flex items-start gap-2.5">
            <TeamMemberAvatar
              avatar={senderMember?.avatar ?? msg.senderName}
              color={senderMember?.color}
              size="md"
              className="mt-0.5"
            />
            <div className="min-w-0 max-w-[88%] flex-1">
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                <span className="text-ui-sm font-semibold text-foreground">{msg.senderName}</span>
                {senderMember?.isAdmin ? (
                  <span className="rounded bg-blue-500/15 px-1.5 py-0.25 text-ui-xs text-blue-600 dark:text-blue-400">
                    {t("teamChat.builder.adminBadge")}
                  </span>
                ) : null}
                {senderMember?.readOnly ? (
                  <span className="rounded bg-amber-500/15 px-1.5 py-0.25 text-ui-xs text-amber-700 dark:text-amber-300">
                    {t("teamChat.builder.readOnlyBadge")}
                  </span>
                ) : null}
                {msg.senderModel ? (
                  <span className="rounded bg-surface-subtle px-1.5 py-0.25 text-ui-xs text-foreground-muted">
                    {formatFriendlySenderModel(msg.senderModel, modelOptions)}
                  </span>
                ) : null}
              </div>

              <div className="rounded-2xl rounded-tl-sm border border-border/80 bg-surface-subtle/50 px-3.5 py-2.5 text-ui-base text-foreground break-words">
                <MessageResponse
                  streaming={false}
                  renderLCodeFileCitations={false}
                  workspacePath={room.project?.workspacePath}
                  workspaceIdentity={room.project?.workspaceIdentity}
                  workspaceRemoteSessionId={room.project?.remoteSessionId}
                  className="text-ui-base leading-relaxed [&_p:first-child]:mt-0 [&_p:last-child]:mb-0"
                >
                  {msg.text}
                </MessageResponse>
              </div>

              {msg.toolSummary && msg.toolSummary.toolCount > 0 ? (
                <div className="mt-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedToolsByMsg((prev) => ({
                        ...prev,
                        [msg.messageId]: !prev[msg.messageId],
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-md bg-surface-subtle px-2 py-1 text-ui-xs text-foreground-muted hover:text-foreground"
                  >
                    <Wrench className="size-3" />
                    <span>
                      {t("teamChat.room.toolSummary", {
                        tools: msg.toolSummary.toolCount,
                        files: msg.toolSummary.editedFiles,
                        seconds: Math.max(
                          0.1,
                          Number(((msg.toolSummary.elapsedMs ?? 0) / 1000).toFixed(1)),
                        ),
                      })}
                    </span>
                    {toolsOpen ? (
                      <ChevronDown className="size-3" />
                    ) : (
                      <ChevronRight className="size-3" />
                    )}
                  </button>
                  {toolsOpen && msg.toolSummary.details.length > 0 ? (
                    <ul className="mt-1 rounded-md border border-border bg-background px-3 py-2 text-ui-xs text-foreground-muted">
                      {msg.toolSummary.details.map((detail, i) => (
                        <li key={i} className="truncate py-0.5">
                          · {detail}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}

      <TeamLiveTurnBubbles
        room={room}
        members={members}
        liveTurns={liveTurns}
        modelOptions={modelOptions}
      />

      <TeamApprovalCards
        approvals={pendingApprovals}
        memberById={memberById}
        busy={busyControl}
        onResolve={(approvalId, decision) => void handleApproval(approvalId, decision)}
      />

      {checkpoint ? (
        <div
          data-testid="team-checkpoint-card"
          className="min-w-0 rounded-xl border border-warning/60 bg-warning/10 p-4 [overflow-wrap:anywhere]"
        >
          <div
            role="status"
            className="flex items-center gap-2 text-ui-sm font-semibold text-foreground"
          >
            <AlertTriangle className="size-4 shrink-0 text-warning" />
            <span>{t(checkpointTitles[checkpoint.reason])}</span>
          </div>
          {checkpoint.observationTarget || checkpoint.hasSessionFailure ? (
            <p className="mt-1 text-ui-xs text-foreground-muted">
              {t(
                checkpoint.observationTarget
                  ? "teamChat.room.checkpointObservationDesc"
                  : "teamChat.room.checkpointSessionDesc",
              )}
            </p>
          ) : null}
          {checkpoint.doneCalls.length > 0 ? (
            <p className="mt-1 text-ui-xs text-foreground-muted">
              {t("teamChat.room.checkpointDesc", { done: checkpoint.doneCalls.length })}
            </p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap gap-1.5 empty:hidden">
            {checkpoint.doneCalls.map((call) => (
              <span
                key={call.callId}
                className="rounded-lg bg-success/15 px-2.5 py-0.5 text-ui-xs font-medium text-foreground"
              >
                ✓ {memberById.get(call.targetMemberId)?.displayName ?? call.targetMemberId}
              </span>
            ))}
            {checkpoint.blockedMembers.map((member) => (
              <span
                key={member.memberId}
                className="rounded-lg bg-warning/20 px-2.5 py-0.5 text-ui-xs font-medium text-foreground"
              >
                {member.displayName} ·{" "}
                {t(checkpointTitles[teamMemberIssue(member) ?? checkpoint.reason])}
              </span>
            ))}
          </div>
          {switchTarget ? (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-ui-xs text-foreground">
              <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                {applyToAllBlocked
                  ? t("teamChat.room.checkpointSwitchModel")
                  : t("teamChat.room.checkpointSwitchTarget", { name: switchTarget.displayName })}
                <select
                  data-testid="team-checkpoint-model-select"
                  disabled={checkpoint.busy}
                  value={replacementKey}
                  onChange={(e) => setSelectedReplacementKey(e.target.value)}
                  className="min-h-8 min-w-0 max-w-full rounded-lg border border-input-border bg-input px-2 text-ui-xs"
                >
                  {modelOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
              {checkpoint.canSwitchAll ? (
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    disabled={checkpoint.busy}
                    checked={applyAllBlocked}
                    onChange={(e) => setApplyAllBlocked(e.target.checked)}
                  />
                  {t("teamChat.room.checkpointApplyAll")}
                </label>
              ) : null}
            </div>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {switchTarget ? (
              <Button
                size="sm"
                data-testid="team-checkpoint-switch-resume-btn"
                disabled={busyControl || checkpoint.busy}
                onClick={() => void handleResumeWithModel(true)}
                className="gap-1"
              >
                <RefreshCw className="size-3.5" />
                {t("teamChat.room.checkpointResumeWithModel")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant={switchTarget ? "outline" : "default"}
              data-testid="team-checkpoint-retry-same-btn"
              disabled={busyControl || checkpoint.busy}
              onClick={() => void handleResumeWithModel(false)}
            >
              {t(checkpointAction(checkpoint, Boolean(switchTarget)))}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
