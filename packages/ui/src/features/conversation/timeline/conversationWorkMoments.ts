import { isMainAgentToolProjectionSource } from "@lcode/shared";
import { isExploreToolCall } from "@/features/tool-calls/model/exploreToolCall.js";
import { resolveToolCallIdentity } from "@/features/tool-calls/model/toolIdentity.js";
import { toolCallPresentationStatus } from "./toolCallPresentationStatus.js";
import type { AssistantTextRow, ToolCallRow } from "@lcode/shared/lcode-protocol-v4";
import { shouldDeferUnclassifiedShellToolCall } from "./conversationAssistantWorkItems.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";
import type { ConversationReasoningVisibility } from "./conversationRowContext.js";
import {
  conversationWorkOperation,
  conversationWorkPhases,
  updatedConversationWorkTask,
} from "./conversationWorkOverview.js";

export interface ConversationWorkMoment {
  id: string;
  title: string;
  officeTitle?: string;
  time?: string;
  rows: readonly AssistantWorkRow[];
  /** 选中时已读到的最大行号，虚拟列表重新挂载该轮后仍使用同一水位。 */
  seenThroughRowId?: number;
}

type MomentRow = AssistantTextRow | ToolCallRow;
export type ConversationWorkMomentVisibility = ConversationReasoningVisibility & {
  messageStreamShowTodos?: boolean;
};
type Visibility = ConversationWorkMomentVisibility;
type ActionKind = "readDocs" | "read" | "editDocs" | "edit" | "execute";
export type ConversationWorkMomentLabels = Record<ActionKind, string> & {
  failed: (action: string) => string;
};
type Labels = ConversationWorkMomentLabels;

// 旧记录也可能把状态写进旁白、计划名或终端说明。只识别整条状态，保留描述具体工作的名称。
export function isConversationThinkingStatus(text: string | undefined): boolean {
  if (!text || text.length > 120) return false;
  const label = text
    .trim()
    .replace(/[.…。]+$/u, "")
    .trim();
  return (
    /^(?:正在)?(?:思考|推理)(?:中)?(?:\s*[·・]\s*持续了(?:几秒|[\d\s分秒]+))?$/u.test(label) ||
    /^(?:thinking|reasoning|thought)(?:\s+for\s+(?:a few|\d+)\s+(?:seconds?|minutes?))?$/iu.test(
      label,
    )
  );
}

const isThinkingStatus = isConversationThinkingStatus;

function visible(row: AssistantWorkRow, options: Visibility): row is MomentRow {
  switch (row.kind) {
    case "assistantText":
      return row.text.trim().length > 0 && !isThinkingStatus(row.text);
    case "toolCall":
      return (
        !row.backgrounded &&
        row.status !== "pendingApproval" &&
        row.status !== "inputStreaming" &&
        row.toolName !== "AskUserQuestion" &&
        row.toolName !== "ExitPlanMode" &&
        row.toolName !== "EnterPlanMode" &&
        !shouldDeferUnclassifiedShellToolCall(row) &&
        (row.toolName !== "TodoWrite" ||
          (options.messageStreamShowTodos === true &&
            !isThinkingStatus(updatedConversationWorkTask(row)?.title))) &&
        (row.toolName !== "Bash" || !isThinkingStatus(conversationWorkOperation(row))) &&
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
  let namedTask = false;
  for (const item of items) {
    if (item.kind !== "assistantHistory") continue;
    for (const row of item.rows) {
      const task = updatedConversationWorkTask(row);
      if (task !== undefined) namedTask = Boolean(task?.title) && !isThinkingStatus(task?.title);
      if (visible(row, options) && (namedTask || momentAction(row))) return true;
    }
  }
  return false;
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
      if (visible(item.row, visibility)) return item.row.rowId;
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
  if (!moment || isThinkingStatus(moment.title)) return result;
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
        (original === current || visible(original, visibility)) &&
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

export interface ConversationMomentAction {
  kind: ActionKind;
  description?: string;
  failed: boolean;
}

export function classifyConversationMomentAction(
  row: AssistantWorkRow,
  options: Visibility,
): ConversationMomentAction | undefined {
  if (!visible(row, options)) return undefined;
  return momentAction(row);
}

function momentAction(row: MomentRow): ConversationMomentAction | undefined {
  if (row.kind !== "toolCall") return;
  const tool = { kind: row.toolName, input: row.input };
  const family = resolveToolCallIdentity(tool).family;
  const status = toolCallPresentationStatus(row);
  if (status === "deferred") return;
  const failed = status === "error";
  const write = family === "file-write";
  if (write || isExploreToolCall(tool)) {
    const input = row.input;
    const path =
      input && typeof input === "object"
        ? "file_path" in input
          ? input.file_path
          : "filePath" in input
            ? input.filePath
            : "path" in input
              ? input.path
              : undefined
        : undefined;
    const doc = typeof path === "string" && /\.(?:md|mdx|rst|adoc)$/iu.test(path);
    return { kind: write ? (doc ? "editDocs" : "edit") : doc ? "readDocs" : "read", failed };
  }
  if (row.toolName === "Bash") {
    const description = conversationWorkOperation(row);
    if (description !== row.toolName) return { kind: "execute", description, failed };
  }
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
    const anchorTime =
      anchor.kind === "toolCall" &&
      typeof anchor.startedAt === "number" &&
      Number.isFinite(anchor.startedAt) &&
      startedAt !== undefined &&
      anchor.createdAt < startedAt &&
      anchor.startedAt >= startedAt
        ? anchor.startedAt
        : anchor.createdAt;
    moments.push({
      id: String(anchor.rowId),
      time: elapsed(anchorTime, startedAt),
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
    if (phase.title && !isThinkingStatus(phase.title)) {
      append(phase.rows[0]!, phase.title, rows);
      continue;
    }
    // 无显式计划时，原实现为每条思考、读取和编辑生成菜单项。只在有工作依据时建段，
    // 夹在动作之间的过程保留给接下来的动作，末尾说明保留给最后一段。
    let group:
      | {
          action: NonNullable<ReturnType<typeof momentAction>>;
          anchor: MomentRow;
          rows: MomentRow[];
        }
      | undefined;
    let detailStart = 0;
    const finish = () => {
      if (!group) return;
      const officeTitle = labels[group.action.kind];
      const title = group.action.description ?? officeTitle;
      append(
        group.anchor,
        group.action.failed ? labels.failed(title) : title,
        group.rows,
        group.action.failed ? labels.failed(officeTitle) : officeTitle,
      );
    };
    for (const [index, row] of rows.entries()) {
      const action = momentAction(row);
      if (!action) continue;
      if (
        !group ||
        group.action.kind !== action.kind ||
        group.action.description !== action.description ||
        group.action.failed !== action.failed
      ) {
        finish();
        group = { action, anchor: row, rows: [] };
      }
      for (; detailStart <= index; detailStart++) group.rows.push(rows[detailStart]!);
    }
    if (group) {
      for (; detailStart < rows.length; detailStart++) group.rows.push(rows[detailStart]!);
      finish();
    }
  }
  return moments;
}
