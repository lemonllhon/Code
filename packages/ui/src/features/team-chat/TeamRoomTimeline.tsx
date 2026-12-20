import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from "lucide-react";
import type {
  TeamApproval,
  TeamCall,
  TeamMember,
  TeamMessage,
  TeamRoom,
  TeamRoomControlInput,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { TeamMemberAvatar } from "./TeamChatAvatarMosaic.js";
import { decodeModelSelectionKey, type TeamModelOption } from "./teamChatModels.js";

export interface TeamRoomTimelineProps {
  room: TeamRoom;
  members: readonly TeamMember[];
  messages: readonly TeamMessage[];
  calls: readonly TeamCall[];
  approvals: readonly TeamApproval[];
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
  calls,
  approvals,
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
  const latestBatchId = calls.at(-1)?.batchId;
  const latestBatch = latestBatchId ? calls.filter((c) => c.batchId === latestBatchId) : [];
  const doneCalls = latestBatch.filter((c) => c.status === "done");
  const blockedCalls = latestBatch.filter(
    (c) => c.status === "rate_limited" || c.status === "failed" || c.status === "paused",
  );
  const blockedMembers = members.filter(
    (m) => m.status === "rate_limited" || m.status === "failed",
  );
  const showCheckpointCard =
    room.status === "paused_rate_limit" ||
    room.status === "paused_stagnant" ||
    blockedMembers.length > 0;
  const pendingApprovals = approvals.filter((a) => a.status === "pending");

  const handleResumeWithModel = async (useNewModel: boolean) => {
    if (busyControl) return;
    setBusyControl(true);
    try {
      const replacement = useNewModel
        ? decodeModelSelectionKey(
            selectedReplacementKey || modelOptions[0]?.key || "",
            undefined,
            modelOptions,
          )
        : undefined;
      await onControl({
        action: "resumeCheckpoint",
        roomId: room.roomId,
        ...(blockedMembers[0] ? { memberId: blockedMembers[0].memberId } : {}),
        ...(replacement ? { modelSelection: replacement } : {}),
        applyToAllBlocked: applyAllBlocked,
      });
    } finally {
      setBusyControl(false);
    }
  };

  const handleApproval = async (approvalId: string, decision: "approve" | "reject") => {
    if (busyControl) return;
    setBusyControl(true);
    try {
      await onControl({ action: "resolveApproval", roomId: room.roomId, approvalId, decision });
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
                    {msg.senderModel}
                  </span>
                ) : null}
              </div>

              <div className="rounded-2xl rounded-tl-sm border border-border/80 bg-surface-subtle/50 px-3.5 py-2.5 text-ui-base text-foreground whitespace-pre-wrap break-words">
                {renderMessageTextWithMentions(msg.text)}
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

      {pendingApprovals.map((approval) => {
        const owner = memberById.get(approval.memberId);
        return (
          <div
            key={approval.approvalId}
            data-testid={`team-approval-card-${approval.approvalId}`}
            className="rounded-xl border border-red-500/40 bg-red-500/5 p-3.5"
          >
            <div className="flex items-center gap-2 text-ui-sm font-semibold text-foreground">
              <ShieldAlert className="size-4 text-red-600 dark:text-red-400" />
              <span>{t("teamChat.room.approvalTitle")}</span>
              {owner ? (
                <span className="text-ui-xs font-normal text-foreground-muted">
                  · {owner.displayName}
                </span>
              ) : null}
            </div>
            <div className="mt-1 text-ui-sm font-medium text-foreground">{approval.title}</div>
            <div className="mt-0.5 text-ui-xs text-foreground-muted break-words">
              {approval.detail}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button
                size="sm"
                data-testid={`team-approval-approve-${approval.approvalId}`}
                disabled={busyControl}
                onClick={() => void handleApproval(approval.approvalId, "approve")}
                className="gap-1"
              >
                <Check className="size-3.5" />
                {t("teamChat.room.approvalApprove")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid={`team-approval-reject-${approval.approvalId}`}
                disabled={busyControl}
                onClick={() => void handleApproval(approval.approvalId, "reject")}
                className="gap-1"
              >
                <X className="size-3.5" />
                {t("teamChat.room.approvalReject")}
              </Button>
            </div>
          </div>
        );
      })}

      {showCheckpointCard ? (
        <div
          data-testid="team-checkpoint-card"
          className="rounded-xl border border-amber-500/60 bg-amber-500/10 p-4"
        >
          <div className="flex items-center gap-2 text-ui-sm font-semibold text-foreground">
            <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
            <span>{t("teamChat.room.checkpointTitle")}</span>
          </div>
          <p className="mt-1 text-ui-xs text-foreground-muted">
            {t("teamChat.room.checkpointDesc", {
              done: doneCalls.length,
              blocked: blockedCalls.length || blockedMembers.length || 1,
            })}
          </p>

          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {doneCalls.map((call) => {
              const target = memberById.get(call.targetMemberId);
              return (
                <span
                  key={call.callId}
                  className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-ui-xs font-medium text-emerald-700 dark:text-emerald-300"
                >
                  ✓ {target?.displayName ?? call.targetMemberId}
                </span>
              );
            })}
            {(blockedCalls.length > 0
              ? blockedCalls.map((c) => memberById.get(c.targetMemberId))
              : blockedMembers
            )
              .filter((m): m is TeamMember => Boolean(m))
              .map((m) => (
                <span
                  key={m.memberId}
                  className="rounded-full bg-amber-500/20 px-2.5 py-0.5 text-ui-xs font-medium text-amber-800 dark:text-amber-200"
                >
                  ⏸ {m.displayName} ({m.lastErrorCode ?? "429"})
                </span>
              ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {modelOptions.length > 0 ? (
              <select
                data-testid="team-checkpoint-model-select"
                aria-label={t("teamChat.room.checkpointSwitchModel")}
                value={selectedReplacementKey}
                onChange={(e) => setSelectedReplacementKey(e.target.value)}
                className="h-8 max-w-full rounded border border-border bg-background px-2 text-ui-xs text-foreground"
              >
                {modelOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : null}
            <label className="flex items-center gap-1.5 text-ui-xs text-foreground">
              <input
                type="checkbox"
                checked={applyAllBlocked}
                onChange={(e) => setApplyAllBlocked(e.target.checked)}
              />
              {t("teamChat.room.checkpointApplyAll")}
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            {modelOptions.length > 0 ? (
              <Button
                size="sm"
                data-testid="team-checkpoint-switch-resume-btn"
                disabled={busyControl}
                onClick={() => void handleResumeWithModel(true)}
                className="gap-1"
              >
                <RefreshCw className="size-3.5" />
                {t("teamChat.room.checkpointResumeWithModel")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              data-testid="team-checkpoint-retry-same-btn"
              disabled={busyControl}
              onClick={() => void handleResumeWithModel(false)}
            >
              {t("teamChat.room.checkpointRetryOriginal")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
