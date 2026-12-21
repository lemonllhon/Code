import { isTeamSessionFailure, resolveTeamCheckpoint } from "@lcode/shared";
import type {
  TeamCall,
  TeamChatNotice,
  TeamRoom,
  TeamRoomControlInput,
  TeamRoomSnapshot,
} from "@lcode/shared";
import type {
  MemberTurnDispatchContext,
  TeamChatStorePort,
  TeamMemberExecutionPort,
} from "./ports.js";

export interface TeamControlHandlerDeps {
  readonly store: TeamChatStorePort;
  readonly runner: TeamMemberExecutionPort;
  readonly activeAbortByKey: Map<string, Set<AbortController>>;
  readonly nowFn: () => number;
  readonly appendSystemEvent: (
    room: TeamRoom,
    text: string,
    meta?: Record<string, unknown>,
    notice?: TeamChatNotice,
  ) => void;
  readonly executeMemberTurn: (
    roomId: string,
    memberId: string,
    context: MemberTurnDispatchContext,
  ) => Promise<void>;
  readonly settleBatchBarrier: (
    roomId: string,
    batchId: string,
    callerMemberId: string,
  ) => Promise<void>;
  readonly settleRoomIdleStatus: (roomId: string) => void;
}

export async function handleResumeCheckpoint(
  deps: TeamControlHandlerDeps,
  input: Extract<TeamRoomControlInput, { action: "resumeCheckpoint" }>,
): Promise<TeamRoomSnapshot> {
  const room = deps.store.getRoom(input.roomId);
  if (!room) throw new Error(`Team room not found: ${input.roomId}`);
  const members = deps.store.listMembers(room.roomId);
  const {
    blockedMembers,
    blockedCalls,
    doneCalls: completedSiblings,
  } = resolveTeamCheckpoint(members, deps.store.listCalls(room.roomId));
  const targets =
    room.status === "paused_stagnant" && blockedMembers.length === 0
      ? members.filter((m) => m.memberId === (room.adminMemberId ?? members[0]?.memberId))
      : blockedMembers;

  // 重复点击或旧客户端的断点请求不能在成员已经执行或结算后再次唤起管理员。
  if (
    targets.length === 0 ||
    room.archivedAt !== undefined ||
    room.status === "archived" ||
    room.status === "paused_approval" ||
    room.status === "running" ||
    members.some((m) => m.status === "working" || m.status === "awaiting_approval") ||
    (input.memberId && !targets.some((m) => m.memberId === input.memberId))
  ) {
    return deps.store.getRoomSnapshot(room.roomId)!;
  }

  const now = deps.nowFn();
  if (input.modelSelection) {
    for (const member of blockedMembers) {
      // 兼容旧卡片传入的批量换模参数。会话恢复必须沿用原成员的模型与绑定。
      if (isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) continue;
      if (!input.applyToAllBlocked && member.memberId !== input.memberId) continue;
      deps.store.upsertMember(room.roomId, {
        ...member,
        modelSelection: input.modelSelection,
        updatedAt: now,
      });
    }
  }

  deps.store.updateRoom({ ...room, status: "running", stagnantCount: 0, updatedAt: now });
  deps.appendSystemEvent(
    room,
    completedSiblings.length > 0
      ? `保留 ${completedSiblings.length} 项已完成成果，正在重试 ${targets.length} 项未完成任务。`
      : blockedMembers.length > 0
        ? "正在重试未完成的任务。"
        : "正在继续推进群任务。",
    { kind: "checkpoint_retrying", skippedCount: completedSiblings.length },
  );

  if (blockedCalls.length > 0) {
    const { batchId, callerMemberId } = blockedCalls[0]!;
    void (async () => {
      await Promise.all(
        blockedCalls.map((call) => {
          const retried: TeamCall = {
            ...call,
            status: "running",
            attempt: call.attempt + 1,
            errorCode: undefined,
            errorMessage: undefined,
            endedAt: undefined,
          };
          deps.store.upsertCall(retried);
          return deps.executeMemberTurn(room.roomId, call.targetMemberId, {
            assignedCall: retried,
            completedSiblingCalls: completedSiblings,
            isResume: true,
            supplementText: input.supplementText,
          });
        }),
      );
      if (deps.store.getRoom(room.roomId)?.partIndex !== room.partIndex) return;
      await deps.settleBatchBarrier(room.roomId, batchId, callerMemberId);
      deps.settleRoomIdleStatus(room.roomId);
    })();
  } else {
    void (async () => {
      await Promise.all(
        targets.map((m) =>
          deps.executeMemberTurn(room.roomId, m.memberId, {
            isResume: true,
            completedSiblingCalls: completedSiblings,
            inviteSeq: m.lastFailureSource?.kind === "invite" ? m.lastFailureSource.seq : undefined,
            supplementText: input.supplementText,
          }),
        ),
      );
      deps.settleRoomIdleStatus(room.roomId);
    })();
  }
  return deps.store.getRoomSnapshot(room.roomId)!;
}

export async function handleControlRoom(
  deps: TeamControlHandlerDeps,
  input: TeamRoomControlInput,
): Promise<TeamRoomSnapshot> {
  if (input.action === "resumeCheckpoint") return handleResumeCheckpoint(deps, input);
  const room = deps.store.getRoom(input.roomId);
  if (!room) throw new Error(`Team room not found: ${input.roomId}`);
  const now = deps.nowFn();

  if (input.action === "stopMember" || input.action === "stopAll") {
    const members = deps.store.listMembers(room.roomId);
    const targets =
      input.action === "stopMember"
        ? members.filter((m) => m.memberId === input.memberId)
        : members.filter(
            (m) =>
              m.status === "working" ||
              m.status === "awaiting_approval" ||
              deps.activeAbortByKey.has(`${room.roomId}:${m.memberId}`),
          );
    for (const m of targets) {
      deps.activeAbortByKey
        .get(`${room.roomId}:${m.memberId}`)
        ?.forEach((controller) => controller.abort());
      if (m.boundSessionId) {
        await deps.runner.stopMemberSession({ room, sessionId: m.boundSessionId });
      }
      deps.store.upsertMember(room.roomId, {
        ...m,
        status: "paused",
        activeTaskSummary: undefined,
        updatedAt: now,
      });
    }
    deps.store.updateRoom({ ...room, status: "idle", updatedAt: now });
    deps.appendSystemEvent(
      room,
      input.action === "stopAll" ? "已全部停止本群活跃任务。" : "已停止成员执行。",
      { kind: input.action },
    );
    return deps.store.getRoomSnapshot(room.roomId)!;
  }

  if (
    input.action === "pauseGoal" ||
    input.action === "resumeGoal" ||
    input.action === "stopGoal"
  ) {
    const { goal, pastGoals } = deps.store.getGoalState(room.roomId);
    if (goal) {
      const nextStatus =
        input.action === "pauseGoal"
          ? "paused"
          : input.action === "resumeGoal"
            ? "active"
            : "stopped";
      deps.store.upsertGoal(
        room.roomId,
        { ...goal, status: nextStatus, updatedAt: now },
        pastGoals,
      );
      deps.appendSystemEvent(
        room,
        input.action === "pauseGoal"
          ? "群目标已暂停推进。"
          : input.action === "resumeGoal"
            ? "群目标已恢复推进。"
            : "群目标已终止。",
        { kind: input.action },
      );
    }
    if ((input.action === "pauseGoal" && input.stopActiveWork) || input.action === "stopGoal") {
      return handleControlRoom(deps, { action: "stopAll", roomId: room.roomId });
    }
    if (input.action === "resumeGoal" && room.adminMemberId) {
      void deps.executeMemberTurn(room.roomId, room.adminMemberId, { isResume: true });
    }
    return deps.store.getRoomSnapshot(room.roomId)!;
  }

  const target = deps.store
    .listApprovals(room.roomId)
    .find((a) => a.approvalId === input.approvalId);
  if (target && target.status === "pending") {
    const approved = input.decision === "approve" || input.decision === "approve_always";
    deps.store.upsertApproval({
      ...target,
      status: approved ? "approved" : "rejected",
      resolvedAt: now,
    });
    if (target.childSessionId) {
      await deps.runner.resolveMemberApproval({
        room,
        sessionId: target.childSessionId,
        interactionId: target.interactionId,
        decision: input.decision,
        note: input.note,
      });
    }
    const member = deps.store.listMembers(room.roomId).find((m) => m.memberId === target.memberId);
    if (member && member.status === "awaiting_approval") {
      deps.store.upsertMember(room.roomId, { ...member, status: "working", updatedAt: now });
    }
    const stillPending = deps.store.listApprovals(room.roomId).some((a) => a.status === "pending");
    if (!stillPending && room.status === "paused_approval") {
      deps.store.updateRoom({ ...room, status: "running", updatedAt: now });
    }
    const actionLabel =
      input.decision === "approve_always" ? "批准（始终允许）" : approved ? "批准" : "拒绝";
    deps.appendSystemEvent(room, `你已${actionLabel}审批：${target.title}`, {
      kind: "approval_resolved",
      approvalId: target.approvalId,
      decision: input.decision,
    });
  }
  return deps.store.getRoomSnapshot(room.roomId)!;
}
