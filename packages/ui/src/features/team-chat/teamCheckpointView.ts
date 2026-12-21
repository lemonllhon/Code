import {
  isTeamSessionFailure,
  isTeamTurnObservation,
  resolveTeamCheckpoint,
  type TeamCall,
  type TeamMember,
  type TeamRoom,
} from "@lcode/shared";

export function teamMemberIssue(
  member: TeamMember,
): "observation" | "session" | "limited" | "failure" | undefined {
  if (member.status !== "failed" && member.status !== "rate_limited") return undefined;
  // 旧版跟踪超时后再次恢复可能被原回合拒绝，须先识别已受理的任务，不能当普通会话失败重发。
  if (isTeamTurnObservation(member.lastErrorCode, member.lastErrorMessage)) return "observation";
  if (isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return "session";
  return member.status === "rate_limited" ? "limited" : "failure";
}

export const checkpointTitles = {
  observation: "teamChat.room.checkpointObservation",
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
  // 同次邀请还有其他失败时，协调器先核对原任务。此时不能把查看进度描述成换模重试。
  const observationTarget = blockedMembers.find(
    (member) => teamMemberIssue(member) === "observation",
  );
  const switchable = observationTarget
    ? []
    : blockedMembers.filter((member) => teamMemberIssue(member) !== "session");
  const batchId = blockedCalls[0]?.batchId;
  return {
    reason,
    blockedMembers,
    doneCalls,
    observationTarget,
    hasSessionFailure: !observationTarget && switchable.length < blockedMembers.length,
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

export function checkpointAction(checkpoint: NonNullable<TeamCheckpointView>, canSwitch: boolean) {
  if (checkpoint.observationTarget) return "teamChat.room.checkpointCheckProgress";
  if (checkpoint.reason === "session") return "teamChat.room.checkpointRetrySession";
  if (checkpoint.reason === "stagnant") return "teamChat.room.quickContinueBtn";
  return canSwitch ? "teamChat.room.checkpointRetryOriginal" : "teamChat.room.checkpointRetry";
}
