import { isTeamSessionFailure, resolveTeamCheckpoint } from "@lcode/shared";
import { shouldObserveMemberTurn } from "./shouldObserveMemberTurn.js";
import type {
  TeamApproval,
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
  readonly isStopping: (roomId: string) => boolean;
  readonly store: TeamChatStorePort;
  readonly runner: TeamMemberExecutionPort;
  readonly activeAbortByKey: Map<string, Set<AbortController>>;
  readonly approvalFlights: Map<string, Promise<void>>;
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
    observeOnly?: boolean,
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
    blockedCalls: failedCalls,
    doneCalls: completedSiblings,
  } = resolveTeamCheckpoint(members, deps.store.listCalls(room.roomId));
  // 查询已受理的任务与重发是两种不同的操作。混合断点先只查进度，不能附带换模或重发其他成员。
  const observations = blockedMembers.filter((member) => {
    if (!isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return false;
    const unread = deps.store
      .listMessages(room.roomId, member.lastReadSeq)
      .filter((m) => m.partIndex === room.partIndex);
    const source = member.lastFailureSource;
    return shouldObserveMemberTurn(
      member,
      unread,
      source?.kind === "invite" ? source.seq : undefined,
    );
  });
  const observeOnly = observations.length > 0;
  const targets = observeOnly
    ? observations
    : room.status === "paused_stagnant" && blockedMembers.length === 0
      ? members.filter((m) => m.memberId === (room.adminMemberId ?? members[0]?.memberId))
      : blockedMembers;
  const blockedCalls = observeOnly
    ? failedCalls.filter((call) => observations.some((m) => m.memberId === call.targetMemberId))
    : failedCalls;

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
  if (input.modelSelection && !observeOnly) {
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
    observeOnly
      ? "正在检查原任务进度，不会重新发送消息。"
      : completedSiblings.length > 0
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
            attempt: observeOnly ? call.attempt : call.attempt + 1,
            errorCode: undefined,
            errorMessage: undefined,
            endedAt: undefined,
          };
          deps.store.upsertCall(retried);
          return deps.executeMemberTurn(room.roomId, call.targetMemberId, {
            assignedCall: retried,
            completedSiblingCalls: completedSiblings,
            isResume: true,
            supplementText: observeOnly ? undefined : input.supplementText,
          });
        }),
      );
      if (
        deps.isStopping(room.roomId) ||
        deps.store.getRoom(room.roomId)?.partIndex !== room.partIndex
      )
        return;
      await deps.settleBatchBarrier(room.roomId, batchId, callerMemberId, observeOnly);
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
            supplementText: observeOnly ? undefined : input.supplementText,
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
  if (target?.status === "pending") {
    // 桌面和手机可能同时操作同一交互。共用首个交付结果，失败只释放在途引用，原审批仍可处理。
    const key = JSON.stringify([room.roomId, target.childSessionId, target.interactionId]);
    let flight = deps.approvalFlights.get(key);
    if (!flight) {
      flight = deliverApproval(deps, room, target, input).finally(() =>
        deps.approvalFlights.delete(key),
      );
      deps.approvalFlights.set(key, flight);
    }
    await flight;
    if (deps.isStopping(room.roomId)) throw new Error("TEAM_OBSERVER_CLOSED");
  }
  return deps.store.getRoomSnapshot(room.roomId)!;
}

async function deliverApproval(
  deps: TeamControlHandlerDeps,
  room: TeamRoom,
  target: TeamApproval,
  input: Extract<TeamRoomControlInput, { action: "resolveApproval" }>,
): Promise<void> {
  const { store } = deps;
  const { roomId } = room;
  const bound = store.listMembers(roomId).find((m) => m.memberId === target.memberId);
  if (!target.childSessionId || bound?.boundSessionId !== target.childSessionId)
    throw new Error("审批对应的原会话已变更，未发送审批决定。");
  await deps.runner.resolveMemberApproval({
    room,
    sessionId: target.childSessionId,
    interactionId: target.interactionId,
    decision: input.decision,
    note: input.note,
  });

  // Host 确认前不能收起卡片；等待期间可能已换段、结算或产生另一条审批，禁止用旧快照覆盖新状态。
  if (deps.isStopping(roomId)) return;
  const latest = store.getRoom(roomId);
  if (!latest || latest.partIndex !== room.partIndex || latest.deletionPending) return;
  const members = store.listMembers(roomId);
  const member = members.find((m) => m.memberId === target.memberId);
  // 旧分段的审批记录仍保留在群历史中，不能阻塞新会话的最后一次审批。
  const pending = store
    .listApprovals(roomId)
    .filter(
      (a) =>
        a.status === "pending" &&
        a.childSessionId &&
        members.some((m) => m.memberId === a.memberId && m.boundSessionId === a.childSessionId),
    );
  const current = pending.find((a) => a.approvalId === target.approvalId);
  if (
    member?.boundSessionId !== target.childSessionId ||
    current?.memberId !== target.memberId ||
    current.childSessionId !== target.childSessionId ||
    current.interactionId !== target.interactionId
  )
    return;

  const now = deps.nowFn();
  const approved = input.decision !== "reject";
  store.upsertApproval({ ...current, status: approved ? "approved" : "rejected", resolvedAt: now });
  if (
    member.status === "awaiting_approval" &&
    !pending.some((a) => a !== current && a.memberId === member.memberId)
  ) {
    store.upsertMember(roomId, { ...member, status: "working", updatedAt: now });
  }
  if (pending.length === 1 && latest.status === "paused_approval") {
    store.updateRoom({ ...latest, status: "running", updatedAt: now });
    // 老版本可能在等审批时已把成员标记为超时，不能让无观察者的群永久停在 running。
    deps.settleRoomIdleStatus(roomId);
  }
  const actionLabel =
    input.decision === "approve_always" ? "批准（始终允许）" : approved ? "批准" : "拒绝";
  deps.appendSystemEvent(latest, `你已${actionLabel}审批：${current.title}`, {
    kind: "approval_resolved",
    approvalId: current.approvalId,
    decision: input.decision,
  });
}
