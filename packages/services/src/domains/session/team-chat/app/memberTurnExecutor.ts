import type {
  ModelSelection,
  TeamCall,
  TeamChatChangeEvent,
  TeamChatNotice,
  TeamMember,
  TeamRoom,
} from "@lcode/shared";
import {
  isRateLimitFailure,
  parseTeamActionsFromReply,
  parseUserMentions,
} from "../domain/protocol.js";
import { buildMemberTurnPrompt } from "../domain/promptBuilder.js";
import { applyMemberTeamActions } from "./actionApplier.js";
import type { TeamChatStorePort, TeamMemberExecutionPort } from "./ports.js";

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatModelLabel(selection?: ModelSelection): string | undefined {
  return selection ? `${selection.providerId}/${selection.modelId}` : undefined;
}

export interface MemberTurnDispatchContext {
  assignedCall?: TeamCall;
  completedSiblingCalls?: readonly TeamCall[];
  isResume?: boolean;
  supplementText?: string;
}

export interface MemberTurnExecutorDeps {
  store: TeamChatStorePort;
  runner: TeamMemberExecutionPort;
  activeAbortByKey: Map<string, AbortController>;
  nowFn: () => number;
  notifyRoom: (roomId: string, kind: TeamChatChangeEvent["kind"], notice?: TeamChatNotice) => void;
  appendSystemEvent: (
    room: TeamRoom,
    text: string,
    meta?: Record<string, unknown>,
    notice?: TeamChatNotice,
  ) => void;
  onAdminDelegations: (
    roomId: string,
    caller: TeamMember,
    delegations: ReadonlyArray<{ to: string; goal: string; taskTitle?: string }>,
  ) => Promise<void>;
}

export async function runSingleMemberTurn(
  deps: MemberTurnExecutorDeps,
  roomId: string,
  memberId: string,
  context: MemberTurnDispatchContext,
): Promise<void> {
  const { store, runner, activeAbortByKey, nowFn, notifyRoom, appendSystemEvent } = deps;
  const room = store.getRoom(roomId);
  if (!room) return;
  const members = store.listMembers(roomId);
  const member = members.find((m) => m.memberId === memberId);
  if (!member) return;

  const updatedMember: TeamMember = {
    ...member,
    status: "working",
    lastErrorCode: undefined,
    lastErrorMessage: undefined,
    activeTaskSummary: context.assignedCall?.goal ?? "正在回复群消息",
    updatedAt: nowFn(),
  };
  store.upsertMember(roomId, updatedMember);
  notifyRoom(roomId, "updated");

  const unreadMessages = store.listMessages(roomId, member.lastReadSeq);
  const unreadAttachments = unreadMessages
    .filter((msg) => msg.senderType === "user" && msg.attachments.length > 0)
    .flatMap((msg) => msg.attachments)
    .slice(-12);

  const prompt = buildMemberTurnPrompt({
    room,
    member: updatedMember,
    members,
    unreadMessages,
    goal: store.getGoalState(roomId).goal,
    tasks: store.listTasks(roomId),
    memories: store.listMemories(roomId, [member.roleName]),
    ...context,
  });

  const abortKey = `${roomId}:${memberId}`;
  const abortController = new AbortController();
  activeAbortByKey.set(abortKey, abortController);

  try {
    let activeSelection = updatedMember.modelSelection;
    let result = await runner.runMemberTurn({
      room,
      member: updatedMember,
      modelSelection: activeSelection,
      prompt,
      ...(unreadAttachments.length > 0 ? { attachments: unreadAttachments } : {}),
      signal: abortController.signal,
      onYieldFloor: () => {
        appendSystemEvent(
          room,
          `${member.displayName} 正在后台持续执行（已让出群发言权，可随时插话）`,
          { kind: "yield_floor", memberId },
        );
      },
      onApprovalRequired: (approval) => {
        const entry = store.upsertApproval({
          approvalId: makeId("tapp"),
          roomId,
          memberId,
          childSessionId: approval.childSessionId,
          interactionId: approval.interactionId,
          title: approval.title,
          detail: approval.detail,
          riskLevel: approval.riskLevel,
          status: "pending",
          createdAt: nowFn(),
        });
        store.upsertMember(roomId, {
          ...updatedMember,
          status: "awaiting_approval",
          updatedAt: nowFn(),
        });
        const latestRoom = store.getRoom(roomId);
        if (latestRoom) {
          store.updateRoom({ ...latestRoom, status: "paused_approval", updatedAt: nowFn() });
        }
        appendSystemEvent(
          room,
          `${member.displayName} 触发高风险操作审批：${approval.title}`,
          { kind: "approval", approvalId: entry.approvalId, memberId },
          {
            kind: "approval_required",
            roomId,
            roomName: room.name,
            memberId,
            summary: `${member.displayName} 等待你批准：${approval.title}`,
          },
        );
      },
    });

    const safeForAutoFallback =
      (updatedMember.readOnly || (result.toolSummary?.editedFiles ?? 0) === 0) &&
      Boolean(updatedMember.fallbackSelection) &&
      !abortController.signal.aborted;
    if (
      (result.rateLimited || isRateLimitFailure(result.errorCode, result.errorMessage)) &&
      safeForAutoFallback &&
      updatedMember.fallbackSelection
    ) {
      activeSelection = updatedMember.fallbackSelection;
      appendSystemEvent(
        room,
        `${member.displayName} 触发 429 限流（安全边界无写入副作用），已自动切换备用模型 ${formatModelLabel(activeSelection)} 继续。`,
        { kind: "auto_fallback", memberId },
      );
      result = await runner.runMemberTurn({
        room,
        member: {
          ...updatedMember,
          boundSessionId: result.sessionId ?? updatedMember.boundSessionId,
        },
        modelSelection: activeSelection,
        prompt,
        ...(unreadAttachments.length > 0 ? { attachments: unreadAttachments } : {}),
        signal: abortController.signal,
      });
    }

    const endNow = nowFn();
    const latestSeq = store.getRoomSnapshot(roomId, 0)?.latestSeq ?? member.lastReadSeq;
    const isRateLimited =
      result.rateLimited || isRateLimitFailure(result.errorCode, result.errorMessage);

    if (result.cancelled) {
      store.upsertMember(roomId, {
        ...updatedMember,
        ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
        status: "paused",
        activeTaskSummary: undefined,
        updatedAt: endNow,
      });
      if (context.assignedCall) {
        store.upsertCall({ ...context.assignedCall, status: "cancelled", endedAt: endNow });
      }
      notifyRoom(roomId, "updated");
      return;
    }

    if (result.errorCode || result.errorMessage) {
      store.upsertMember(roomId, {
        ...updatedMember,
        ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
        status: isRateLimited ? "rate_limited" : "failed",
        lastErrorCode: result.errorCode ?? (isRateLimited ? "provider.rate_limited" : "failed"),
        lastErrorMessage: result.errorMessage ?? "Execution failed",
        activeTaskSummary: undefined,
        updatedAt: endNow,
      });
      if (context.assignedCall) {
        store.upsertCall({
          ...context.assignedCall,
          status: isRateLimited ? "rate_limited" : "failed",
          endedAt: endNow,
          errorCode: result.errorCode,
          errorMessage: result.errorMessage,
        });
      }
      const curRoom = store.getRoom(roomId);
      if (curRoom && isRateLimited) {
        store.updateRoom({ ...curRoom, status: "paused_rate_limit", updatedAt: endNow });
        appendSystemEvent(
          curRoom,
          `${member.displayName} 触发 429 模型限流已暂停在断点（已完成成员成果保留），可换模型续跑或直接输入「继续」。`,
          {
            kind: "rate_limited",
            memberId,
            errorCode: result.errorCode ?? "provider.rate_limited",
          },
          {
            kind: "rate_limited",
            roomId,
            roomName: curRoom.name,
            memberId,
            summary: `${member.displayName} 触发模型限流，群已停在安全断点等待续跑`,
          },
        );
      } else if (curRoom) {
        appendSystemEvent(
          curRoom,
          `${member.displayName} 执行失败：${result.errorMessage ?? result.errorCode}`,
          { kind: "member_failed", memberId },
        );
      }
      return;
    }

    const { cleanText, actions } = parseTeamActionsFromReply(result.text);
    const replyMentions = parseUserMentions(cleanText, members).displayTokens;
    const appended = store.appendMessage(roomId, {
      roomId,
      messageId: makeId("tmsg"),
      partIndex: room.partIndex,
      envelope: context.assignedCall ? "result" : "visible",
      senderType: "member",
      senderMemberId: member.memberId,
      senderName: member.displayName,
      senderRole: member.roleName,
      senderModel: formatModelLabel(activeSelection),
      text: cleanText || "已完成任务。",
      mentions: replyMentions,
      attachments: [],
      ...(result.toolSummary ? { toolSummary: result.toolSummary } : {}),
      createdAt: endNow,
    });

    store.upsertMember(roomId, {
      ...updatedMember,
      ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
      status: context.assignedCall ? "done" : "idle",
      activeTaskSummary: undefined,
      lastReadSeq: Math.max(latestSeq, appended.seq),
      updatedAt: endNow,
    });
    if (context.assignedCall) {
      store.upsertCall({
        ...context.assignedCall,
        status: "done",
        endedAt: endNow,
        resultSummary: (cleanText || "Completed").slice(0, 1000),
      });
    }
    notifyRoom(roomId, "message");

    if (actions) {
      const applied = applyMemberTeamActions({
        store,
        room: store.getRoom(roomId) ?? room,
        member: updatedMember,
        members: store.listMembers(roomId),
        actions,
        now: endNow,
      });
      for (const line of applied.eventLines) {
        appendSystemEvent(room, line, { kind: "action_event", memberId });
      }
      for (const notice of applied.notices) {
        notifyRoom(roomId, "notice", notice);
      }
      if (actions.delegate?.length && updatedMember.isAdmin) {
        await deps.onAdminDelegations(roomId, updatedMember, actions.delegate);
      }
    }
  } finally {
    activeAbortByKey.delete(abortKey);
  }
}
