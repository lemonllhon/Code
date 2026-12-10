import { isMainAgentToolProjectionSource } from "@lcode/shared";
import type { AssistantTextRow } from "@lcode/shared/lcode-protocol-v4";
import { shouldDeferUnclassifiedShellToolCall } from "./conversationAssistantWorkItems.js";
import {
  isConversationReasoningRowVisible,
  type ConversationRowRenderContext,
} from "./conversationRowContext.js";
import {
  isLiveProcessRowActive,
  isRunningMaintenanceTimelineMarker,
} from "./conversationToolLiveSummary.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "./conversationTurnFlowItems.js";

function latestCandidate(
  rows: readonly AssistantWorkRow[],
  visibility: Pick<
    ConversationRowRenderContext,
    "messageStreamShowReasoning" | "messageStreamFirstReasoningRowId" | "messageStreamShowTodos"
  >,
) {
  // 根因：自动压缩或目标验证期间，运行中的 timelineMarker 位于 assistantHistory，折叠态此前
  // 只扫描 text/reasoning/toolCall，导致用户看到静默“工作中 N 秒”而不知正在压缩。优先返回
  // 运行中的维护 marker，保证折叠态及时呈现真实进度。
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (isRunningMaintenanceTimelineMarker(row)) return row;
  }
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

export function resolveWorkSegmentLiveFeedback(options: {
  rows: readonly AssistantWorkRow[];
  flowItems: readonly ConversationTurnFlowItem[];
  context: ConversationRowRenderContext;
  open: boolean;
  reviewing: boolean;
  showLiveProcess: boolean;
  showMaintenanceLiveProcess: boolean;
}) {
  const { rows, flowItems, context, open, reviewing, showLiveProcess, showMaintenanceLiveProcess } =
    options;
  const candidate =
    (showLiveProcess || showMaintenanceLiveProcess) && !reviewing
      ? latestFoldedConversationProcessRow(rows, context, flowItems)
      : undefined;
  // 根因：自动压缩期间 chatLoadingBlockedByActiveWork 会关闭底部 ChatLoading（showLiveProcess=false），
  // 若同步压制折叠态实时行，折叠中的「正在压缩上下文」marker 会被完全隐藏。当存在运行中的维护
  // marker（compact / goalVerify）时，允许在折叠态单独浮出该 marker。
  const latestRow = showLiveProcess || candidate?.kind === "timelineMarker" ? candidate : undefined;
  const liveRow = open ? undefined : latestRow;
  const hasRunningMaintenanceMarker = rows.some(isRunningMaintenanceTimelineMarker);
  const hasActiveCandidateRow = candidate !== undefined && isLiveProcessRowActive(candidate);
  const liveActivity =
    !reviewing &&
    context.sessionActivity &&
    (showLiveProcess ||
      (showMaintenanceLiveProcess && context.sessionActivity.phase === "compacting")) &&
    !hasActiveCandidateRow &&
    !(context.sessionActivity.phase === "compacting" && open && hasRunningMaintenanceMarker)
      ? context.sessionActivity
      : undefined;
  return {
    latestRow,
    // 根因：折叠工作头展开后，ConversationWorkPhases 此前直接消费 latestRow，
    // 导致 liveActivity（如长上下文等待模型响应）激活时仍叠加一条已完成的“已执行”工具预览。
    // 修复依据：展开态阶段预览与折叠态共用同一互斥边界，liveActivity 激活时让位。
    expandedLiveRow: liveActivity ? undefined : latestRow,
    liveRow: liveActivity ? undefined : liveRow,
    liveActivity,
    hideHeaderToolAction:
      showLiveProcess || Boolean(liveActivity) || liveRow?.kind === "timelineMarker",
  };
}

/** 选取折叠运行态最新非空过程旁白（过滤空白 text_start 壳行），不施加行数/高度上限。 */
export function resolveFoldedNarrationRow(
  segment: {
    workStatus?: { state: string };
    overview?: unknown;
    assistantHistoryRows: readonly { kind: string; text?: string }[];
  },
  reviewing: boolean,
): AssistantTextRow | undefined {
  if (segment.workStatus?.state !== "running" || !segment.overview || reviewing) {
    return undefined;
  }
  return segment.assistantHistoryRows.findLast(
    (row): row is AssistantTextRow =>
      row.kind === "assistantText" && typeof row.text === "string" && row.text.trim().length > 0,
  ) as AssistantTextRow | undefined;
}
