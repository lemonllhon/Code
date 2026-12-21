import {
  isTeamSessionFailure,
  resolveTeamCheckpoint,
  type TeamCall,
  type TeamMember,
  type TeamRoom,
} from "@lcode/shared";

export function teamMemberIssue(member: TeamMember): "session" | "limited" | "failure" | undefined {
  if (member.status !== "failed" && member.status !== "rate_limited") return undefined;
  if (isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return "session";
  return member.status === "rate_limited" ? "limited" : "failure";
}

export const checkpointTitles = {
  session: "teamChat.room.checkpointSession",
  failure: "teamChat.room.checkpointFailure",
  limited: "teamChat.room.checkpointTitle",
  mixed: "teamChat.room.checkpointMixed",
  stagnant: "teamChat.room.statusStagnant",
};

export function teamCheckpointReason(
  room: TeamRoom,
  members: readonly TeamMember[],
): keyof typeof checkpointTitles | null {
  if (room.archivedAt !== undefined || room.status === "archived") return null;
  let reason: ReturnType<typeof teamMemberIssue>;
  for (const member of members) {
    const issue = teamMemberIssue(member);
    if (!issue) continue;
    if (reason && reason !== issue) return "mixed";
    reason = issue;
  }
  if (reason) return reason;
  if (room.status === "paused_stagnant") return "stagnant";
  return room.status === "paused_rate_limit" ? "limited" : null;
}

export function teamCheckpointView(
  room: TeamRoom,
  members: readonly TeamMember[],
  calls: readonly TeamCall[],
  submitting: boolean,
) {
  // 独立回合失败时，旧委派记录仍在快照中。只用调度器认定的本次断点展示成果及确定换模对象。
  const { blockedMembers, blockedCalls, doneCalls } = resolveTeamCheckpoint(members, calls);
  const reason = teamCheckpointReason(room, blockedMembers);
  if (!reason) return null;
  const switchable = blockedMembers.filter((member) => teamMemberIssue(member) !== "session");
  const batchId = blockedCalls[0]?.batchId;
  return {
    reason,
    blockedMembers,
    doneCalls,
    hasSessionFailure: switchable.length < blockedMembers.length,
    switchTarget:
      reason === "stagnant"
        ? undefined
        : (switchable.find((m) => m.status === "rate_limited") ?? switchable[0]),
    canSwitchAll: switchable.length > 1 && switchable.length === blockedMembers.length,
    busy:
      submitting ||
      room.status === "running" ||
      room.status === "paused_approval" ||
      (reason !== "stagnant" && blockedMembers.length === 0) ||
      calls.some(
        (call) =>
          call.batchId === batchId && (call.status === "running" || call.status === "queued"),
      ) ||
      members.some(
        (member) => member.status === "working" || member.status === "awaiting_approval",
      ),
  };
}

export type TeamCheckpointView = ReturnType<typeof teamCheckpointView>;
