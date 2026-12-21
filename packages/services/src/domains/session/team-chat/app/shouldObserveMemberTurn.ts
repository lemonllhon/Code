import {
  isTeamSessionFailure,
  isTeamTurnObservation,
  type TeamMember,
  type TeamMessage,
} from "@lcode/shared";

/** 调用方只传当前群段的未读记录。断点选择和执行必须对同一轮次作出相同判断。 */
export function shouldObserveMemberTurn(
  member: TeamMember,
  unread: readonly TeamMessage[],
  inviteSeq?: number,
): boolean {
  if (isTeamTurnObservation(member.lastErrorCode, member.lastErrorMessage)) return true;
  if (!isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)) return false;
  // 旧版多次恢复失败会覆盖最初的超时码。只认本成员在原邀请后的系统事件，不采信用户正文。
  const after = Math.max(
    member.lastReadSeq,
    inviteSeq ?? unread.findLast((msg) => msg.senderType === "user")?.seq ?? 0,
  );
  return unread.some(
    (msg) =>
      msg.seq > after &&
      msg.senderType === "system" &&
      msg.meta?.kind === "member_failed" &&
      msg.meta.memberId === member.memberId &&
      msg.text.endsWith("Member turn timed out waiting for completion."),
  );
}
