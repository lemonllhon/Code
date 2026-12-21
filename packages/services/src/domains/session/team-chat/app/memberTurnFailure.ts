import type { TeamMember, TeamRoom } from "@lcode/shared";
import { isRateLimitFailure } from "../domain/protocol.js";
import type {
  MemberTurnRunResult,
  MemberTurnDispatchContext,
  MemberTurnExecutorDeps,
} from "./ports.js";

export function memberTurnSource(
  context: MemberTurnDispatchContext,
): TeamMember["lastFailureSource"] {
  if (context.assignedCall) return { kind: "call", callId: context.assignedCall.callId };
  if (context.inviteSeq) return { kind: "invite", seq: context.inviteSeq };
  const batchId = context.completedSiblingCalls?.[0]?.batchId;
  return batchId ? { kind: "summary", batchId } : undefined;
}

// 成员、委派和群通知使用同一次失败分类。直接邀请和汇总没有委派 ID，仍须保留来源。
export function recordMemberTurnFailure(
  deps: MemberTurnExecutorDeps,
  room: TeamRoom,
  currentMember: TeamMember,
  context: MemberTurnDispatchContext,
  result: MemberTurnRunResult,
) {
  const { store, appendSystemEvent } = deps;
  const { roomId } = room;
  const { memberId } = currentMember;
  const endNow = deps.nowFn();
  const isRateLimited = isRateLimitFailure(
    result.errorCode,
    result.errorMessage,
    result.rateLimited,
  );
  store.upsertMember(roomId, {
    ...currentMember,
    ...(result.sessionId ? { boundSessionId: result.sessionId } : {}),
    status: isRateLimited ? "rate_limited" : "failed",
    lastErrorCode: result.errorCode ?? (isRateLimited ? "provider.rate_limited" : "failed"),
    lastErrorMessage: result.errorMessage ?? "Execution failed",
    lastTurnMessageId: result.observedMessageId,
    lastFailureSource: memberTurnSource(context),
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
      `${currentMember.displayName} 触发 429 模型限流已暂停在断点（已完成成员成果保留），可换模型续跑或直接输入「继续」。`,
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
        summary: `${currentMember.displayName} 触发模型限流，群已停在安全断点等待续跑`,
      },
    );
  } else if (curRoom) {
    const stillWorking = store.listMembers(roomId).some((m) => m.status === "working");
    if (!stillWorking && curRoom.status === "running") {
      store.updateRoom({ ...curRoom, status: "idle", updatedAt: endNow });
    }
    appendSystemEvent(
      curRoom,
      `${currentMember.displayName} 执行失败：${result.errorMessage ?? result.errorCode}`,
      { kind: "member_failed", memberId },
    );
  }
}
