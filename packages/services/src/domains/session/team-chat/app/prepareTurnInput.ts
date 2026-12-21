import { isTeamSessionFailure, type TeamMember, type TeamRoom } from "@lcode/shared";
import { lastWorkInvite, shouldObserveMemberTurn } from "./shouldObserveMemberTurn.js";
import { buildMemberTurnPrompt } from "../domain/promptBuilder.js";
import type { MemberTurnDispatchContext, TeamChatStorePort } from "./ports.js";

export function prepareTurnInput(
  store: TeamChatStorePort,
  room: TeamRoom,
  member: TeamMember,
  members: readonly TeamMember[],
  context: MemberTurnDispatchContext,
) {
  const { roomId } = room;
  // 重试事件可能挤掉原提问。按邀请序号保留当时的输入，旧版断点从未读消息中定位提问。
  const unread = store
    .listMessages(roomId, member.lastReadSeq)
    .filter((msg) => msg.partIndex === room.partIndex);
  const inviteSeq =
    context.inviteSeq ??
    (context.isResume &&
    !context.assignedCall &&
    !context.completedSiblingCalls?.length &&
    isTeamSessionFailure(member.lastErrorCode, member.lastErrorMessage)
      ? lastWorkInvite(unread)?.seq
      : undefined);
  const unreadMessages = inviteSeq ? unread.filter((msg) => msg.seq <= inviteSeq) : unread;
  const observeOnly = context.isResume && shouldObserveMemberTurn(member, unread, inviteSeq);
  // 邀请时已记录点名。重试沿用原路由，不能按重试口令或当前成员昵称重新推断。
  const invite = unreadMessages.find((msg) => msg.seq === inviteSeq && msg.senderType === "user");
  const coordinationOnly =
    member.isAdmin &&
    members.length > 1 &&
    !context.assignedCall &&
    !invite?.mentions.length &&
    !observeOnly;
  const unreadAttachments = unreadMessages
    .filter((msg) => msg.senderType === "user" && msg.attachments.length > 0)
    .flatMap((msg) => msg.attachments)
    .slice(-12);

  const prompt = buildMemberTurnPrompt({
    room,
    member,
    members,
    coordinationOnly,
    unreadMessages,
    goal: store.getGoalState(roomId).goal,
    tasks: store.listTasks(roomId),
    memories: store.listMemories(roomId, [member.roleName]),
    ...context,
  });
  return { prompt, invite, inviteSeq, observeOnly, coordinationOnly, unreadAttachments };
}
