import type { ModelSelection, TeamMember } from "@lcode/shared";
import { canReceiveDelegation, parseTeamActionsFromReply } from "../domain/protocol.js";
import { requestCoordinationDecision } from "../domain/promptBuilder.js";
import type { MemberTurnRunRequest, MemberTurnRunResult, TeamChatStorePort } from "./ports.js";

/** 只有原分工答复明确结束但没有决定时，才能在同一会话追问一次。不能复制用户指令或附件。 */
export function coordinationFollowup(
  store: TeamChatStorePort,
  request: MemberTurnRunRequest,
  result: MemberTurnRunResult,
  member: TeamMember,
  modelSelection?: ModelSelection,
): MemberTurnRunRequest | undefined {
  if (
    !request.coordinationOnly ||
    request.observeTurn ||
    request.signal.aborted ||
    result.errorCode ||
    result.errorMessage ||
    result.rateLimited ||
    result.cancelled ||
    result.toolSummary?.toolCount ||
    !member.lastTurnMessageId ||
    !result.sessionId ||
    member.boundSessionId !== result.sessionId ||
    parseTeamActionsFromReply(result.text).actions
  )
    return;
  const { roomId } = request.room;
  const room = store.getRoom(roomId);
  const members = store.listMembers(roomId);
  const current = members.find((m) => m.memberId === member.memberId);
  if (
    !room ||
    room.partIndex !== request.room.partIndex ||
    room.status !== "running" ||
    current?.status !== "working" ||
    current.lastTurnMessageId !== member.lastTurnMessageId ||
    current.boundSessionId !== result.sessionId ||
    !members.some(canReceiveDelegation)
  )
    return;
  return {
    ...request,
    room,
    member: current,
    modelSelection,
    attachments: undefined,
    prompt: requestCoordinationDecision(members),
  };
}
