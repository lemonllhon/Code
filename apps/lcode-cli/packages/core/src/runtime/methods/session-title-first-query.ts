import {
  SessionEventType,
  selectActiveConversationBranch,
  traceContextToLogContext,
} from "../deps.js";
import type {
  MessageId,
  MessageWithParts,
  SessionInfo,
  SessionTitleSource,
  TraceContext,
} from "../deps.js";
import { titleFromInput } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { resolvePreparedSessionTitle } from "../prepared-session-title.js";

export const GENERATED_TITLE_EXPECTED_SOURCES: readonly SessionTitleSource[] = [
  "default",
  "first_input",
  "generated",
];

/**
 * 首轮（turnNumber === 0）新用户消息落库后同步初始标题：
 * - 普通首发时 ensureSessionPersisted 已写入相同 title/titleSource，此处无变化直接跳过；
 * - 首条消息被 editUserQuery/rewind 撤回后重发新首条消息时，sessionPersisted 已为 true，
 *   此处在非 custom 前提下用 CAS 同步新首条回退标题（或匹配的 preparedTitle）并发事件。
 */
export async function syncFirstTurnInitialSessionTitle(
  this: AgentRuntimeInternal,
  input: string,
  messageID: MessageId,
  traceContext: TraceContext,
): Promise<void> {
  if (!this.sessionStore || this.config.parentSessionId) return;
  if (this.config.taskType && this.config.taskType !== "interactive") return;
  if (this.turnNumber !== 0) return;
  const session = await this.sessionStore.getSession(this.sessionId);
  if (!session || session.parentID || session.taskType !== "interactive") return;
  if (session.titleSource === "custom") return;

  const preparedTitle = resolvePreparedSessionTitle(this.config, input);
  const nextTitle = preparedTitle ?? titleFromInput(input);
  const nextSource: SessionTitleSource = preparedTitle ? "generated" : "first_input";
  if (session.title === nextTitle && session.titleSource === nextSource) {
    return;
  }

  const previousTitle = session.title;
  const updated = await this.sessionStore.updateSession({
    expectedTitleSources: GENERATED_TITLE_EXPECTED_SOURCES,
    id: this.sessionId,
    title: nextTitle,
    titleMessageID: messageID,
    titleSource: nextSource,
  });
  if (!updated || updated.title !== nextTitle || updated.titleSource !== nextSource) {
    return;
  }
  await this.appendEvent(
    this.createEvent(
      SessionEventType.SessionTitleUpdated,
      {
        messageID,
        previousTitle,
        source: nextSource,
        title: nextTitle,
      },
      traceContext,
    ),
    traceContext,
  );
}

export async function shouldSkipGeneratedTitleForFirstQueryEdit(
  this: AgentRuntimeInternal,
  session: SessionInfo,
  messageID: MessageId | undefined,
  traceContext: TraceContext,
): Promise<boolean> {
  if (!(await isSuppressedByFirstQueryEdit.call(this, session, messageID))) return false;
  this.logger?.debug("Session title generation skipped", {
    ...traceContextToLogContext(traceContext),
    event: "session_title_generation.skipped",
    module: "core.runtime",
    reason: "first_query_edited",
  });
  return true;
}

async function isSuppressedByFirstQueryEdit(
  this: AgentRuntimeInternal,
  session: SessionInfo,
  messageID: MessageId | undefined,
): Promise<boolean> {
  // 编辑首条 query 会通过 conversation_rewind 把 target 指向旧用户消息。
  // 旧 query 的标题请求即使已经发出，也只能记录用量，不能再写回会话标题。
  if (messageID && session.revert?.targetMessageID === messageID) return true;
  const revert = session.revert;
  if (revert?.kind !== "conversation_rewind" || !revert.targetMessageID) return false;
  if (!messageID) {
    return hasEditedFirstVisibleUserQueryWithoutMessageId.call(this, session);
  }
  const messages = await loadMessagesForFirstQueryCheck.call(this);
  if (!messages) return false;
  const activeMessages = selectActiveConversationBranch(messages, {
    branchCutAfterMessageId: revert.branchCutAfterMessageID,
    rewindCreatedMessageId: revert.createdMessageID,
    rewindKeptMessageIds: revert.keptMessageIDs,
    rewindTargetMessageId: revert.targetMessageID,
  });
  const firstActiveUserMessage = activeMessages.find(isVisibleRealUserMessage);
  // 原因：旧逻辑仅检查 revert.keptMessageIDs 是否含用户消息，导致编辑重发后的新首条消息（位于 branchCut 之后）也被永久判定为“已编辑跳过”；
  // 修复依据：核验目标 messageID 是否仍为当前活跃分支的首条可见真实用户消息——旧消息必被拦截，新首条消息正常放行概括。
  return firstActiveUserMessage?.info.id !== messageID;
}

async function loadMessagesForFirstQueryCheck(
  this: AgentRuntimeInternal,
): Promise<MessageWithParts[] | null> {
  if (this.sessionStore?.messageInfos) {
    const infos = await this.sessionStore.messageInfos({ sessionID: this.sessionId });
    return infos.map((info) => ({ info, parts: [] }));
  }
  if (this.sessionStore?.messages) {
    return this.sessionStore.messages({ sessionID: this.sessionId });
  }
  return null;
}

async function hasEditedFirstVisibleUserQueryWithoutMessageId(
  this: AgentRuntimeInternal,
  session: SessionInfo,
): Promise<boolean> {
  const revert = session.revert;
  if (revert?.kind !== "conversation_rewind" || !revert.targetMessageID) return false;
  const keptMessageIds = new Set(revert.keptMessageIDs ?? []);
  if (keptMessageIds.size === 0) return true;

  const messages = await loadMessagesForFirstQueryCheck.call(this);
  if (!messages) return false;
  return !messages.some(
    (message) => keptMessageIds.has(message.info.id) && isVisibleRealUserMessage(message),
  );
}

function isVisibleRealUserMessage(message: MessageWithParts): boolean {
  const info = message.info;
  return info.role === "user" && info.synthetic !== true && info.visibility !== "model-only";
}
