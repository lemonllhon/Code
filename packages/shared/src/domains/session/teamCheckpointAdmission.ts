import {
  isTeamSessionFailure,
  resolveTeamCheckpoint,
  type TeamApproval,
  type TeamCall,
  type TeamMember,
  type TeamRoom,
} from "./teamChatTypes.js";

/** 桌面、手机和服务端统一判断。并行时只允许用户明确选择已失败的断点。 */
export function canResumeTeamCheckpoint(
  room: TeamRoom,
  members: readonly TeamMember[],
  calls: readonly TeamCall[],
  approvals: readonly TeamApproval[],
  explicitMember = true,
): boolean {
  if (
    room.archivedAt !== undefined ||
    room.status === "archived" ||
    room.deletionPending ||
    room.status === "paused_approval" ||
    members.some((m) => m.status === "awaiting_approval") ||
    approvals.some(
      (approval) =>
        approval.roomId === room.roomId &&
        approval.status === "pending" &&
        members.some(
          (m) => m.memberId === approval.memberId && m.boundSessionId === approval.childSessionId,
        ),
    )
  )
    return false;

  const { blockedMembers, blockedCalls } = resolveTeamCheckpoint(members, calls);
  const working = members.some((m) => m.status === "working");
  if (!blockedMembers.length) return room.status === "paused_stagnant" && !working;
  const active = calls.filter((c) => c.status === "running" || c.status === "queued");
  if (active.some((c) => blockedMembers.some((m) => m.memberId === c.targetMemberId))) return false;
  const batch = blockedCalls[0]?.batchId;
  const parallel = working || active.some((c) => c.batchId === batch);
  if (!parallel) return room.status !== "running";

  // 其他成员工作不应锁住已失败目标。限流、会话恢复和受理状态不明仍等原批次结束。
  return (
    explicitMember &&
    (room.status === "running" || room.status === "idle") &&
    blockedMembers.every(
      (member) =>
        member.status === "failed" &&
        !isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage) &&
        (member.lastFailureSource?.kind !== "call" ||
          blockedCalls.some((c) => c.targetMemberId === member.memberId)),
    )
  );
}
