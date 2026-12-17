import {
  SESSION_HISTORY_SEARCH_SESSION_CHARACTER_LIMIT,
  SESSION_TRANSCRIPT_SNAPSHOT_MAX_DATA_BYTES,
  SESSION_TRANSCRIPT_SNAPSHOT_MAX_MESSAGE_ROWS,
  SESSION_TRANSCRIPT_SNAPSHOT_MAX_PART_ROWS,
  type MessageId,
  type MessageWithParts,
  type SessionId,
  type SessionInfo,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { activeReviewWindowMessages } from "../../memory/review-session-window.js";
import { projectSessionHistorySearchText } from "../../session-context/session-history-search.js";
import { canReadSessionContextFromWorkspace } from "../../session-context/workspace-session-scope.js";

const CHARACTER_LIMIT = 6000;
const USER_HEAD_BUDGET = 1800;
// 原因：旧 96 条/384 分片/96KB 且未启用 searchable_text 时，工具输出与思考块会挤掉本轮起始 user 消息，
// 同时固定 512 输出 token 上限会被内置思考模型耗尽并触发 length 丢弃；
// 修复依据：使用标准有界快照窗口并配合 searchable_text 跳过工具/思考大块，输出预算统一交由 auxiliaryModelOptions 托管。
const LIMITS = {
  maxMessageRows: SESSION_TRANSCRIPT_SNAPSHOT_MAX_MESSAGE_ROWS,
  maxPartRows: SESSION_TRANSCRIPT_SNAPSHOT_MAX_PART_ROWS,
  maxDataBytes: SESSION_TRANSCRIPT_SNAPSHOT_MAX_DATA_BYTES,
};
const START_PROBE_LIMITS = { maxMessageRows: 1, maxPartRows: 32, maxDataBytes: 65_536 };

export interface ComposerPredictionTranscriptBoundary {
  messageId: string;
  startMessageId?: string;
}

export async function readComposerPredictionTurn(
  runtime: AgentRuntimeInternal,
  boundary: ComposerPredictionTranscriptBoundary,
): Promise<string | undefined> {
  const window = await runtime.sessionStore?.readTranscriptWindow?.({
    sessionID: runtime.sessionId as SessionId,
    throughMessageID: boundary.messageId as MessageId,
    limits: LIMITS,
    partFilter: "searchable_text",
  });
  const session = window?.session;
  if (
    !window ||
    !session ||
    session.id !== runtime.sessionId ||
    session.time.archived !== undefined ||
    !canReadSessionContextFromWorkspace(session, {
      workspaceRoot: runtime.workspaceRoot,
      workspaceIdentity: runtime.config.workspaceIdentity,
    })
  )
    return undefined;
  const active = activeReviewWindowMessages(window, session, boundary.messageId, "active-branch");
  if (!active) return undefined;
  const boundaryMessage = active.at(-1);
  if (!isEligibleBoundaryAssistantMessage(boundaryMessage)) return undefined;
  const cleanSession: SessionInfo = { ...session, revert: undefined };
  const turnMessages = await resolveTurnMessages(
    runtime,
    window.prefixTruncated,
    active,
    session,
    cleanSession,
    boundary,
  );
  if (!turnMessages) return undefined;
  return projectTurnConversation(turnMessages, cleanSession);
}

function isEligibleBoundaryAssistantMessage(message: MessageWithParts | undefined): boolean {
  if (!message || message.info.role !== "assistant") return false;
  if (message.info.error || message.info.summary === true || message.info.finish === "tool-calls") {
    return false;
  }
  return true;
}

function hasVisibleRealUserText(message: MessageWithParts, cleanSession: SessionInfo): boolean {
  return (
    message.info.role === "user" &&
    projectSessionHistorySearchText({
      messages: [message],
      session: cleanSession,
      characterLimit: 1,
    }).searchText.length > 0
  );
}

async function probeStartMessage(
  runtime: AgentRuntimeInternal,
  session: SessionInfo,
  cleanSession: SessionInfo,
  startMessageId: string,
): Promise<MessageWithParts | undefined> {
  const startWindow = await runtime.sessionStore?.readTranscriptWindow?.({
    sessionID: runtime.sessionId as SessionId,
    throughMessageID: startMessageId as MessageId,
    limits: START_PROBE_LIMITS,
    partFilter: "searchable_text",
  });
  if (!startWindow || startWindow.session?.id !== session.id || startWindow.truncated) {
    return undefined;
  }
  const verifiedStart = session.revert?.targetMessageID
    ? activeReviewWindowMessages(startWindow, session, startMessageId, "active-branch")
    : startWindow.messages;
  const startMessage = verifiedStart?.at(-1);
  if (
    !startMessage ||
    startMessage.info.id !== startMessageId ||
    !hasVisibleRealUserText(startMessage, cleanSession)
  ) {
    return undefined;
  }
  return startMessage;
}

async function resolveTurnMessages(
  runtime: AgentRuntimeInternal,
  prefixTruncated: boolean,
  active: MessageWithParts[],
  session: SessionInfo,
  cleanSession: SessionInfo,
  boundary: ComposerPredictionTranscriptBoundary,
): Promise<MessageWithParts[] | undefined> {
  // 原因：多步工具循环会在轮内注入 synthetic: true 的 user 提醒消息，直接取最后一条 role=user 会把真实用户轮误杀；
  // 修复依据：优先锚定本轮登记的 startMessageId（或 assistant.parentID），无显式锚点时仅放行处于未收口 tool-calls 步骤之间的轮内提醒，绝不跨已完成旧轮次或把独立 synthetic 轮次当成真实用户轮。
  if (boundary.startMessageId) {
    const startIndex = active.findIndex((message) => message.info.id === boundary.startMessageId);
    if (startIndex >= 0) {
      return hasVisibleRealUserText(active[startIndex]!, cleanSession)
        ? active.slice(startIndex)
        : undefined;
    }
    if (
      !prefixTruncated ||
      active.some((message) => hasVisibleRealUserText(message, cleanSession))
    ) {
      return undefined;
    }
    const startMessage = await probeStartMessage(
      runtime,
      session,
      cleanSession,
      boundary.startMessageId,
    );
    return startMessage ? [startMessage, ...active] : undefined;
  }

  const boundaryMessage = active.at(-1);
  const parentId =
    boundaryMessage?.info.role === "assistant" ? boundaryMessage.info.parentID : undefined;
  if (parentId) {
    const parentIndex = active.findIndex((message) => message.info.id === parentId);
    if (parentIndex >= 0) {
      return hasVisibleRealUserText(active[parentIndex]!, cleanSession)
        ? active.slice(parentIndex)
        : undefined;
    }
    if (prefixTruncated && !active.some((message) => hasVisibleRealUserText(message, cleanSession))) {
      const startMessage = await probeStartMessage(runtime, session, cleanSession, parentId);
      return startMessage ? [startMessage, ...active] : undefined;
    }
  }

  const realUserIndex = active.findLastIndex((message) =>
    hasVisibleRealUserText(message, cleanSession),
  );
  if (realUserIndex < 0) return undefined;
  for (let index = realUserIndex + 1; index < active.length; index += 1) {
    if (active[index]!.info.role !== "user") continue;
    const between = active.slice(realUserIndex + 1, index);
    const isInTurnToolLoopReminder =
      between.some((message) => message.info.role === "assistant") &&
      between.every(
        (message) => message.info.role !== "assistant" || message.info.finish === "tool-calls",
      );
    if (!isInTurnToolLoopReminder) return undefined;
  }
  return active.slice(realUserIndex);
}

function projectTurnConversation(
  turnMessages: MessageWithParts[],
  cleanSession: SessionInfo,
): string | undefined {
  const full = projectSessionHistorySearchText({
    messages: turnMessages,
    session: cleanSession,
    characterLimit: CHARACTER_LIMIT,
  });
  if (!full.searchText) return undefined;
  if (!full.truncated) return full.searchText;

  // 原因：超 6000 字长轮次按前缀截断会直接丢弃末尾最终 assistant 结论，导致模型误判任务未完成而返回空建议；
  // 修复依据：超限时固定保留起始用户请求前缀 + 末尾助手收尾结论尾部，总长度仍严格不超过 CHARACTER_LIMIT。
  const userHead = projectSessionHistorySearchText({
    messages: [turnMessages[0]!],
    session: cleanSession,
    characterLimit: USER_HEAD_BUDGET,
  }).searchText;
  if (!userHead) return undefined;
  const assistantBudget = CHARACTER_LIMIT - userHead.length - 2;
  if (assistantBudget <= 0) return userHead;

  const tailChunks: string[] = [];
  let remaining = assistantBudget;
  for (let index = turnMessages.length - 1; index >= 1 && remaining > 0; index -= 1) {
    const message = turnMessages[index]!;
    if (message.info.role !== "assistant") continue;
    const projected = projectSessionHistorySearchText({
      messages: [message],
      session: cleanSession,
      characterLimit: SESSION_HISTORY_SEARCH_SESSION_CHARACTER_LIMIT,
    }).searchText;
    if (!projected) continue;
    const separator = tailChunks.length === 0 ? 0 : 2;
    const budget = remaining - separator;
    if (budget <= 0) break;
    if (projected.length <= budget) {
      tailChunks.push(projected);
      remaining -= separator + projected.length;
    } else {
      const sliced = sliceAssistantTail(projected, budget);
      if (sliced) {
        tailChunks.push(sliced);
      }
      break;
    }
  }
  if (tailChunks.length === 0) return full.searchText;
  tailChunks.reverse();
  return `${userHead}\n\n${tailChunks.join("\n\n")}`;
}

function sliceAssistantTail(chunk: string, budget: number): string | undefined {
  const prefix = "Assistant: ...";
  if (budget <= prefix.length) return undefined;
  const body = chunk.startsWith("Assistant: ") ? chunk.slice("Assistant: ".length) : chunk;
  let tail = body.slice(-(budget - prefix.length));
  if (/^[\uDC00-\uDFFF]/u.test(tail)) tail = tail.slice(1);
  return tail ? `${prefix}${tail}` : undefined;
}
