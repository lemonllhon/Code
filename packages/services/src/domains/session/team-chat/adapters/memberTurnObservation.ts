import { textFromLCodeMessageParts, type LCodeSessionStateSnapshot } from "@lcode/shared";
import type { MemberTurnRunRequest, MemberTurnRunResult } from "../app/ports.js";
import { formatTeamPromptMessage } from "../domain/promptBuilder.js";

export function unconfirmedTurn(
  sessionId?: string,
  observedMessageId?: string,
): MemberTurnRunResult {
  return {
    sessionId,
    observedMessageId,
    text: "",
    errorCode: "member_turn_unconfirmed",
    errorMessage: "暂时无法核实原任务的执行结果，已保留原会话和工作树，未重新发送。",
  };
}

/** 旧版只保存了群邀请序号。校验原会话最新真实用户输入，拒绝从历史中挑选相似答复。 */
export function locateObservedTurn(
  snapshot: LCodeSessionStateSnapshot,
  request: MemberTurnRunRequest,
  expectedId?: string,
) {
  const { messages, session } = snapshot;
  const index = messages.findLastIndex(({ info }) => info.role === "user" && !info.synthetic);
  const user = messages[index];
  if (!user || user.info.sessionId !== session.sessionId || !user.info.messageId) return;
  if (expectedId) {
    if (user.info.messageId !== expectedId) return;
  } else {
    const invite = request.observeTurn?.invite;
    const { room, member } = request;
    if (
      !invite ||
      invite.roomId !== room.roomId ||
      invite.partIndex !== room.partIndex ||
      invite.senderType !== "user" ||
      user.info.time.created < invite.createdAt
    )
      return;
    const text = textFromLCodeMessageParts(user.parts);
    const header = `<lcode_team_context room="${room.name}" part="${room.partIndex}">\nYou are "${member.displayName}" (role: ${member.roleName},`;
    if (
      !text.startsWith(header) ||
      !text.includes(`\n${formatTeamPromptMessage(invite)}\n</recent_room_messages>`)
    )
      return;
  }
  // todo 提醒可以穿插在原轮内；后续后台通知也有自己的回复，不能拼入原任务。
  const answers = messages
    .slice(index + 1)
    .filter(
      ({ info }) =>
        info.role === "assistant" &&
        info.sessionId === session.sessionId &&
        info.parentMessageId === user.info.messageId,
    );
  const last = answers.at(-1)?.info;
  const complete =
    last?.role === "assistant" &&
    last.time.completed !== undefined &&
    (last.finish === "stop" || Boolean(last.error));
  const background = messages
    .slice(index + 1)
    .some(
      ({ info }) =>
        info.role === "user" &&
        info.synthetic &&
        info.semantics?.kind === "background_notification",
    );
  return {
    messageId: user.info.messageId,
    startedAt: user.info.time.created,
    answers,
    complete,
    background,
  };
}
