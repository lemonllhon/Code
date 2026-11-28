import { isMainAgentToolProjectionSource } from "@lcode/shared";
import { shouldDeferUnclassifiedShellToolCall } from "./conversationAssistantWorkItems.js";
import {
  isConversationReasoningRowVisible,
  type ConversationRowRenderContext,
} from "./conversationRowContext.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";

function latestCandidate(
  rows: readonly AssistantWorkRow[],
  visibility: Pick<
    ConversationRowRenderContext,
    "messageStreamShowReasoning" | "messageStreamFirstReasoningRowId" | "messageStreamShowTodos"
  >,
) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.kind === "assistantText" && row.text.trim()) return row;
    if (
      row.kind === "reasoning" &&
      row.text.trim() &&
      isConversationReasoningRowVisible(row.rowId, visibility)
    )
      return row;
    if (
      row.kind !== "toolCall" ||
      row.backgrounded ||
      !isMainAgentToolProjectionSource(row.input, row.display)
    )
      continue;
    if (
      row.status === "pendingApproval" ||
      row.toolName === "AskUserQuestion" ||
      row.toolName === "ExitPlanMode"
    )
      return undefined;
    if (row.toolName === "TodoWrite" && !visibility.messageStreamShowTodos) continue;
    if (shouldDeferUnclassifiedShellToolCall(row)) continue;
    return row;
  }
  return undefined;
}

export function latestFoldedConversationProcessRow(
  rows: readonly AssistantWorkRow[],
  visibility: Parameters<typeof latestCandidate>[1],
  flowItems: readonly ConversationTurnFlowItem[],
) {
  const candidate = latestCandidate(rows, visibility);
  if (!candidate) return undefined;
  for (let index = flowItems.length - 1; index >= 0; index--) {
    const item = flowItems[index]!;
    if (item.kind === "cuaGroup" && item.events.some((event) => event.row === candidate)) {
      // CUA 已把同一回复的正文与工具合并。沿用该组的动作摘要，同时避免复制外置组或泄露内部正文。
      return item.flowKind === "assistantHistory"
        ? item.rows.findLast(
            (row) =>
              row.rowId <= candidate.rowId &&
              !row.backgrounded &&
              isMainAgentToolProjectionSource(row.input, row.display),
          )
        : undefined;
    }
    if (item.kind === "assistantHistory" && item.rows.includes(candidate)) {
      // 新正文会在原位显示，不能继续把更早的工具误作当前进展。
      return candidate.kind === "assistantText" ? undefined : candidate;
    }
  }
  return undefined;
}
