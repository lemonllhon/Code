import { isMainAgentToolProjectionSource } from "@lcode/shared";
import { getPathLeaf } from "@/lib/path.js";
import type { AssistantTextRow, ReasoningRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { shouldDeferUnclassifiedShellToolCall } from "./conversationAssistantWorkItems.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";
import {
  isConversationReasoningRowVisible,
  type ConversationReasoningVisibility,
} from "./conversationRowContext.js";
import { conversationWorkOperation, conversationWorkPhases } from "./conversationWorkOverview.js";

export interface ConversationWorkMoment {
  id: string;
  title: string;
  officeTitle?: string;
  time?: string;
  rows: readonly AssistantWorkRow[];
  /** 选中时已读到的最大行号，虚拟列表重新挂载该轮后仍使用同一水位。 */
  seenThroughRowId?: number;
}

type MomentRow = AssistantTextRow | ReasoningRow | ToolCallRow;
type Visibility = ConversationReasoningVisibility & { messageStreamShowTodos?: boolean };
type Labels = { reasoning: string; progress: string };

function visible(row: AssistantWorkRow, options: Visibility): row is MomentRow {
  switch (row.kind) {
    case "assistantText":
      return row.text.trim().length > 0;
    case "reasoning":
      return isConversationReasoningRowVisible(row.rowId, options) && row.text.trim().length > 0;
    case "toolCall":
      return (
        !row.backgrounded &&
        row.status !== "pendingApproval" &&
        row.status !== "inputStreaming" &&
        row.toolName !== "AskUserQuestion" &&
        row.toolName !== "ExitPlanMode" &&
        row.toolName !== "EnterPlanMode" &&
        !shouldDeferUnclassifiedShellToolCall(row) &&
        (row.toolName !== "TodoWrite" || options.messageStreamShowTodos === true) &&
        isMainAgentToolProjectionSource(row.input, row.display)
      );
    default:
      return false;
  }
}

export function hasConversationWorkMoments(
  items: readonly ConversationTurnFlowItem[],
  options: Visibility,
) {
  return items.some(
    (item) => item.kind === "assistantHistory" && item.rows.some((row) => visible(row, options)),
  );
}

export function latestConversationActivityRowId(
  items: readonly ConversationTurnFlowItem[],
  visibility: Visibility,
  afterRowId = -Infinity,
): number | undefined {
  // 行号单调，固定时刻后只查新增的尾部，抵达选中时的已读行即可停止。
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "assistantText") {
      if (item.row.rowId <= afterRowId) return;
      if (item.row.text.trim()) return item.row.rowId;
    } else if (item.kind === "assistantHistory" || item.kind === "assistantWork") {
      for (let j = item.rows.length - 1; j >= 0; j--) {
        const row = item.rows[j]!;
        if (row.rowId <= afterRowId) return;
        if (visible(row, visibility)) return row.rowId;
      }
    }
  }
}

export function conversationMomentTitle(moment: ConversationWorkMoment, office: boolean) {
  return office ? (moment.officeTitle ?? moment.title) : moment.title;
}

function findHistoryRow(rows: readonly AssistantWorkRow[], id: number) {
  let low = 0;
  let high = rows.length - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const row = rows[mid]!;
    if (row.rowId === id) return row;
    if (row.rowId < id) low = mid + 1;
    else high = mid - 1;
  }
}

export function resolvePinnedMomentRows(
  moment: ConversationWorkMoment | null,
  items: readonly ConversationTurnFlowItem[],
  visibility: Visibility,
): AssistantWorkRow[] {
  const result: AssistantWorkRow[] = [];
  if (!moment) return result;
  // 捕获的是当时内容，可见资格仍以当前 flow 为准。按有序锚点查询，避免一次回看给整段历史建立副本。
  let next = 0;
  for (const item of items) {
    if (next === moment.rows.length) break;
    if (item.kind !== "assistantHistory" || !item.rows.length) continue;
    const firstId = item.rows[0]!.rowId;
    const lastId = item.rows.at(-1)!.rowId;
    while (next < moment.rows.length && moment.rows[next]!.rowId <= lastId) {
      const original = moment.rows[next++]!;
      if (original.rowId < firstId) continue;
      const current = findHistoryRow(item.rows, original.rowId);
      if (
        current &&
        current.kind === original.kind &&
        current.entityId === original.entityId &&
        current.turnId === original.turnId &&
        visible(current, visibility) &&
        (current.kind !== "toolCall" ||
          (original.kind === "toolCall" &&
            current.toolCallId === original.toolCallId &&
            current.toolName === original.toolName))
      ) {
        result.push(original);
      }
    }
  }
  return result;
}

function fileOperation(row: ToolCallRow) {
  if (!["Read", "Write", "Edit", "MultiEdit"].includes(row.toolName)) return;
  const input = row.input;
  if (!input || typeof input !== "object") return;
  const path =
    "file_path" in input
      ? input.file_path
      : "filePath" in input
        ? input.filePath
        : "path" in input
          ? input.path
          : undefined;
  if (typeof path !== "string" || !path.trim() || path.length > 32768 || /[\r\n]|:\/\//u.test(path))
    return;
  return row.toolName + " · " + getPathLeaf(path.trim());
}

function elapsed(at: number, start?: number): string | undefined {
  if (!start || !Number.isFinite(start) || !Number.isFinite(at) || at < start) return;
  const seconds = Math.floor((at - start) / 1000);
  return [Math.floor(seconds / 60), seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function buildConversationWorkMoments(
  items: readonly ConversationTurnFlowItem[],
  startedAt: number | undefined,
  visibility: Visibility,
  labels: Labels,
): ConversationWorkMoment[] {
  const moments: ConversationWorkMoment[] = [];
  function append(
    anchor: AssistantWorkRow,
    title: string,
    rows: readonly MomentRow[],
    officeTitle?: string,
  ) {
    moments.push({
      id: String(anchor.rowId),
      time: elapsed(anchor.createdAt, startedAt),
      title: title.slice(0, 160).replace(/\s+/gu, " ").trim(),
      officeTitle: officeTitle?.slice(0, 160),
      rows,
    });
  }
  // 从正式 flow 中读取可折叠历史。CUA 聚合已经消费的行、外置最终答复与交互不能单独泄漏到筛选记录。
  const history = items.flatMap((item) => (item.kind === "assistantHistory" ? item.rows : []));
  for (const phase of conversationWorkPhases(history)) {
    const rows = phase.rows.filter((row): row is MomentRow => visible(row, visibility));
    if (!rows.length) continue;
    if (phase.title) {
      append(phase.rows[0]!, phase.title, rows);
      continue;
    }
    for (const row of rows) {
      const title =
        row.kind === "toolCall"
          ? (fileOperation(row) ?? conversationWorkOperation(row))
          : row.kind === "reasoning"
            ? labels.reasoning
            : labels.progress;
      append(row, title, [row], row.kind === "toolCall" ? row.toolName : undefined);
    }
  }
  return moments;
}
