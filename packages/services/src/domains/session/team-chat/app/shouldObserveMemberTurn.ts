import {
  isTeamSessionFailure,
  isTeamTurnObservation,
  type TeamMember,
  type TeamMessage,
  type TeamRoom,
} from "@lcode/shared";
import type { TeamChatStorePort } from "./ports.js";

export function lastWorkInvite(messages: readonly TeamMessage[]) {
  // 续跑口令也展示在时间线上，但不应覆盖旧断点的邀请或遮住其后的超时记录。
  return messages.findLast(
    (msg) => msg.senderType === "user" && msg.meta?.kind !== "checkpoint_continue",
  );
}

export function needsTurnObservation(store: TeamChatStorePort, room: TeamRoom, member: TeamMember) {
  if (!isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return false;
  const unread = store
    .listMessages(room.roomId, member.lastReadSeq)
    .filter((msg) => msg.partIndex === room.partIndex);
  const source = member.lastFailureSource;
  return shouldObserveMemberTurn(
    member,
    unread,
    source?.kind === "invite" ? source.seq : undefined,
  );
}

/** 调用方只传当前群段的未读记录。断点选择和执行必须对同一轮次作出相同判断。 */
export function shouldObserveMemberTurn(
  member: TeamMember,
  unread: readonly TeamMessage[],
  inviteSeq?: number,
): boolean {
  if (isTeamTurnObservation(member.lastErrorCode, member.lastErrorMessage)) return true;
  if (!isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return false;
  // 旧版多次恢复失败会覆盖最初的超时码。只认本成员在原邀请后的系统事件，不采信用户正文。
  const after = Math.max(member.lastReadSeq, inviteSeq ?? lastWorkInvite(unread)?.seq ?? 0);
  return unread.some(
    (msg) =>
      msg.seq > after &&
      msg.senderType === "system" &&
      msg.meta?.kind === "member_failed" &&
      msg.meta.memberId === member.memberId &&
      msg.text.endsWith("Member turn timed out waiting for completion."),
  );
}
