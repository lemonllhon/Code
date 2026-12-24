import { memberTurnSource, recordMemberTurnFailure } from "./memberTurnFailure.js";
import { TEAM_OBSERVER_CLOSED } from "./ports.js";
import { isTeamSessionFailure, resolveWorkspaceKey } from "@lcode/shared";
import { prepareTurnInput } from "./prepareTurnInput.js";
import type { ModelSelection, TeamMember } from "@lcode/shared";
import {
  canReceiveDelegation,
  isRateLimitFailure,
  parseTeamActionsFromReply,
  parseUserMentions,
} from "../domain/protocol.js";
import { applyMemberTeamActions } from "./actionApplier.js";
import { coordinationFollowup } from "./coordinationDecision.js";
import type {
  MemberTurnDispatchContext,
  MemberTurnExecutorDeps,
  MemberTurnOutcome,
  MemberTurnRunRequest,
} from "./ports.js";

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatModelLabel(selection?: ModelSelection): string | undefined {
  return selection ? `${selection.providerId}/${selection.modelId}` : undefined;
}

export async function runSingleMemberTurn(
  deps: MemberTurnExecutorDeps,
  roomId: string,
  memberId: string,
  context: MemberTurnDispatchContext,
): Promise<MemberTurnOutcome> {
  const { store, runner, activeAbortByKey, nowFn, notifyRoom, appendSystemEvent } = deps;
  const room = store.getRoom(roomId);
  if (!room) return;
  const members = store.listMembers(roomId);
  const member = members.find((m) => m.memberId === memberId);
  if (!member) return;

  const abortController = new AbortController();
  const updatedMember: TeamMember = {
    ...member,
    status: "working",
    lastErrorCode: undefined,
    lastErrorMessage: undefined,
    // 成功结算前保留来源；若跟踪中关闭窗口，下次只能按原任务重新挂接。
    lastFailureSource:
      memberTurnSource(context) ?? (context.isResume ? member.lastFailureSource : undefined),
    lastTurnMessageId: context.isResume ? member.lastTurnMessageId : undefined,
    activeTaskSummary: context.assignedCall?.goal,
    updatedAt: nowFn(),
  };
  store.upsertMember(roomId, updatedMember);
  notifyRoom(roomId, "updated");

  const currentPart = () =>
    abortController.signal.reason !== TEAM_OBSERVER_CLOSED &&
    store.getRoom(roomId)?.partIndex === room.partIndex;
  const { prompt, invite, inviteSeq, observeOnly, coordinationOnly, unreadAttachments } =
    prepareTurnInput(store, room, member, members, context);

  const abortKey = `${roomId}:${memberId}`;
  // 插话、委派汇总可能重叠，同成员的后续回合不能覆盖上一轮的停止句柄。
  const controllers = activeAbortByKey.get(abortKey) ?? new Set<AbortController>();
  controllers.add(abortController);
  activeAbortByKey.set(abortKey, controllers);

  let currentMember = updatedMember;

  try {
    let activeSelection = currentMember.modelSelection;
    const request: MemberTurnRunRequest = {
      room,
      member: currentMember,
      coordinationOnly,
      ...(observeOnly
        ? {
            observeTurn: {
              messageId: member.lastTurnMessageId,
              invite,
            },
          }
        : {}),
      worktreeSourceSessionId:
        room.project?.isolation === "worktree" &&
        !room.project.executionBindingId &&
        !currentMember.boundSessionId
          ? members.find((candidate) => candidate.boundSessionId)?.boundSessionId
          : undefined,
      modelSelection: activeSelection,
      prompt,
      ...(unreadAttachments.length > 0 ? { attachments: unreadAttachments } : {}),
      signal: abortController.signal,
      onMessageObserved: (lastTurnMessageId) => {
        if (!currentPart()) return;
        currentMember = { ...currentMember, lastTurnMessageId, updatedAt: nowFn() };
        store.upsertMember(roomId, currentMember);
      },
      onSessionBound: (boundSessionId) => {
        if (!currentPart()) return;
        currentMember = { ...currentMember, boundSessionId, updatedAt: nowFn() };
        store.upsertMember(roomId, currentMember);
      },
      onProjectWorktreeBound: ({ executionBindingId, worktreeBranch }) => {
        if (abortController.signal.aborted) return false;
        const latestRoom = store.getRoom(roomId);
        // 并行恢复只能认领原项目同一段的工作树，迟到的回调不能覆盖已有树。
        if (
          !room.project ||
          !latestRoom?.project ||
          room.partIndex !== latestRoom.partIndex ||
          resolveWorkspaceKey(room.project) !== resolveWorkspaceKey(latestRoom.project)
        ) {
          return false;
        }
        if (latestRoom.project.executionBindingId === executionBindingId) return;
        if (latestRoom.project.executionBindingId) return false;
        store.updateRoom({
          ...latestRoom,
          project: {
            ...latestRoom.project,
            executionBindingId,
            ...(worktreeBranch ? { worktreeBranch } : {}),
          },
          updatedAt: nowFn(),
        });
        notifyRoom(roomId, "updated");
      },
      onLiveProgress: (progress) => {
        if (abortController.signal.aborted) return;
        deps.setLiveTurn(roomId, {
          memberId,
          phase: progress.phase,
          text: progress.text ?? "",
          activeTools: [...(progress.activeTools ?? [])],
          recentTools: progress.recentTools,
          toolCount: progress.toolCount ?? 0,
          elapsedMs: progress.elapsedMs,
          updatedAt: nowFn(),
        });
      },
      onYieldFloor: () => {
        if (!currentPart()) return;
        appendSystemEvent(
          room,
          `${member.displayName} 正在后台持续执行（已让出群发言权，可随时插话）`,
          { kind: "yield_floor", memberId },
        );
      },
      onApprovalRequired: (approval) => {
        if (!currentPart()) return;
        // 断线重挂不再产生第二张相同交互的审批卡。
        const existing = store
          .listApprovals(roomId)
          .find(
            (a) =>
              a.memberId === memberId &&
              a.childSessionId === approval.childSessionId &&
              a.interactionId === approval.interactionId,
          );
        if (existing && existing.status !== "pending") return;
        const entry =
          existing ??
          store.upsertApproval({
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
          ...currentMember,
          status: "awaiting_approval",
          updatedAt: nowFn(),
        });
        const latestRoom = store.getRoom(roomId);
        if (latestRoom) {
          store.updateRoom({ ...latestRoom, status: "paused_approval", updatedAt: nowFn() });
        }
        if (existing) {
          notifyRoom(roomId, "updated");
          return;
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
    };
    let result = await runner.runMemberTurn(request);
    if (!currentPart()) return;
    const safeForAutoFallback =
      !observeOnly &&
      (updatedMember.readOnly || (result.toolSummary?.editedFiles ?? 0) === 0) &&
      Boolean(updatedMember.fallbackSelection) &&
      !abortController.signal.aborted;
    if (
      isRateLimitFailure(result.errorCode, result.errorMessage, result.rateLimited) &&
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
        ...request,
        member: {
          ...currentMember,
          boundSessionId: result.sessionId ?? currentMember.boundSessionId,
        },
        modelSelection: activeSelection,
      });
      if (!currentPart()) return;
    }

    const planning = coordinationOnly && !context.completedSiblingCalls?.length;
    if (planning) {
      const clarification = coordinationFollowup(
        store,
        request,
        result,
        currentMember,
        activeSelection,
      );
      if (clarification) {
        result = await runner.runMemberTurn(clarification);
        if (!currentPart()) return;
      }
    }

    const endNow = nowFn();
    const latestSeq = store.getRoomSnapshot(roomId, 0)?.latestSeq ?? member.lastReadSeq;

    if (result.cancelled || abortController.signal.aborted) {
      store.upsertMember(roomId, {
        ...currentMember,
        ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
        status: "paused",
        activeTaskSummary: undefined,
        updatedAt: endNow,
      });
      if (context.assignedCall) {
        store.upsertCall({ ...context.assignedCall, status: "cancelled", endedAt: endNow });
      }
      deps.clearLiveTurn(roomId, memberId);
      notifyRoom(roomId, "updated");
      return;
    }

    if (result.errorCode || result.errorMessage) {
      deps.clearLiveTurn(roomId, memberId);
      recordMemberTurnFailure(deps, room, currentMember, { ...context, inviteSeq }, result);
      return;
    }

    const { cleanText, actions } = parseTeamActionsFromReply(result.text);
    const delegates = coordinationOnly ? actions?.delegate : undefined;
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
      text:
        cleanText ||
        (delegates?.length
          ? "正在分配成员任务。"
          : coordinationOnly
            ? "本轮未派发成员任务。"
            : "已完成任务。"),
      mentions: replyMentions,
      attachments: [],
      ...(result.toolSummary ? { toolSummary: result.toolSummary } : {}),
      createdAt: endNow,
    });

    store.upsertMember(roomId, {
      ...currentMember,
      ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
      status: context.assignedCall ? "done" : "idle",
      lastFailureSource: undefined,
      lastTurnMessageId: undefined,
      activeTaskSummary: undefined,
      lastReadSeq: Math.max(latestSeq, appended.seq),
      updatedAt: endNow,
    });
    // 房间在整批成员及汇总结束后统一收口，避免派发前短暂切到空闲。
    let completedBatch = false;
    if (context.assignedCall) {
      completedBatch = store.finishCall({
        ...context.assignedCall,
        status: "done",
        endedAt: endNow,
        resultSummary: (cleanText || "Completed").slice(0, 1000),
      });
    }
    deps.clearLiveTurn(roomId, memberId);

    // 补取迟到答复仅恢复展示和任务板结算，不能再次执行委派或其他副作用。
    if (actions && !observeOnly) {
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
    }
    // 单独的任务动作没有后续委派事件，必须先写入再通知，否则订阅方读到的仍是空板。
    notifyRoom(roomId, "message");
    // 保留讨论答复，但派发结果只能由协调器确认，不能把模型正文中的承诺当成委派成功。
    if (planning && !actions && cleanText && members.some(canReceiveDelegation)) {
      appendSystemEvent(room, "没有收到有效的分工决定，本轮未派发任务。可直接 @成员 指定工作。", {
        kind: "delegate_rejected",
      });
    }
    if (delegates?.length && !abortController.signal.aborted) {
      await deps.onAdminDelegations(roomId, updatedMember, delegates);
    }
    if (completedBatch) return "batch_completed";
  } catch (err) {
    // 底层 V4 命令拒收或 RPC 异常必须收敛为失败状态并通知用户，避免成员永远停在「执行中」。
    if (!currentPart()) return;
    const message = err instanceof Error ? err.message : String(err);
    const errorCode = observeOnly
      ? "member_turn_unconfirmed"
      : isTeamSessionFailure(undefined, message)
        ? "session_not_found"
        : isRateLimitFailure(undefined, message)
          ? "provider.rate_limited"
          : "execution_error";
    recordMemberTurnFailure(
      deps,
      room,
      currentMember,
      { ...context, inviteSeq },
      {
        text: "",
        errorCode,
        errorMessage: observeOnly ? "未能核实原任务状态，未重新发送。" : message,
        observedMessageId: observeOnly ? member.lastTurnMessageId : undefined,
      },
    );
  } finally {
    controllers.delete(abortController);
    if (!controllers.size) {
      deps.clearLiveTurn(roomId, memberId);
      activeAbortByKey.delete(abortKey);
    }
  }
}
