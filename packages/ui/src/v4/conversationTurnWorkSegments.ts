import type {
  AssistantTextRow,
  ConversationRow,
  SessionPhase,
  TurnHeaderRow,
  UserInputRow,
} from "@lcode/shared/lcode-protocol-v4";
import {
  ENABLE_CUA_TOOL_CALL_GROUPING,
  prepareCuaGroupFlowItems,
} from "@/v4/conversationCuaGroups.js";
import { buildConversationFlowItems } from "@/v4/conversationTurnFlowItems.js";
import type { AssistantWorkRow, ConversationTurnFlowItem } from "@/v4/conversationTurnFlowItems.js";

import { conversationWorkOverview } from "./conversationWorkOverview.js";

export interface ConversationTurnWorkStatus {
  state: "running" | "completed" | "interrupted";
  durationMs?: number;
}

export interface ConversationTurnWorkSegment {
  key: string;
  triggerRow?: UserInputRow;
  flowItems: ConversationTurnFlowItem[];
  assistantWorkRows: AssistantWorkRow[];
  assistantHistoryRows: AssistantWorkRow[];
  assistantFollowingRows: AssistantWorkRow[];
  assistantHistoryDefaultOpen: boolean;
  workStatus?: ConversationTurnWorkStatus;
  overview?: ReturnType<typeof conversationWorkOverview>;
}

export function resolveConversationTurnWorkStatus(
  header: TurnHeaderRow | undefined,
  workRows: readonly AssistantWorkRow[],
  isRunning: boolean,
  durationMs: number | undefined,
  isInterrupted = false,
): ConversationTurnWorkStatus | undefined {
  if (header?.executionKind === "controlOnly") return undefined;
  const hasWork =
    isRunning ||
    workRows.length > 0 ||
    (header?.executionKind === "agent" ? durationMs !== undefined : (durationMs ?? 0) > 0);
  if (!hasWork) return undefined;
  return {
    state: isRunning ? "running" : isInterrupted ? "interrupted" : "completed",
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

export function resolveConversationTurnWorkDurationMs(
  header: TurnHeaderRow | undefined,
  options: { nowMs?: number },
  isRunning: boolean,
): number | undefined {
  if (!header) return undefined;
  if (header.activeMs !== undefined) return header.activeMs;
  if (header.endedAt !== undefined) return Math.max(header.endedAt - header.startedAt, 0);
  // UI 每秒传入 nowMs 只用于运行中“工作中 N 秒”；完成态缺少
  // activeMs/endedAt 时不能继续吃当前时钟，否则历史“已工作”会随时间增长。
  if (isRunning && options.nowMs !== undefined) {
    return Math.max(options.nowMs - header.startedAt, 0);
  }
  return undefined;
}

interface DraftVisualWorkSegment {
  orderedRows: ConversationRow[];
  triggerRow?: UserInputRow;
}

function isUserInputRow(row: ConversationRow): row is UserInputRow {
  return row.kind === "userInput";
}

function isAssistantTextRow(row: ConversationRow): row is AssistantTextRow {
  return row.kind === "assistantText";
}

function isAssistantWorkRow(row: ConversationRow): row is AssistantWorkRow {
  return row.kind !== "turnHeader" && row.kind !== "userInput";
}

function isInteractiveTailTool(row: AssistantWorkRow): boolean {
  return (
    row.kind === "toolCall" &&
    (row.toolName === "ExitPlanMode" || row.toolName === "AskUserQuestion")
  );
}

/**
 * 判断某条 assistantText 之后是否仍有非收尾交互的实质执行工作行。
 * 根因：手动停止、升级重启或上下文压缩中断时，旧快照可能给中途旁白挂上 canRetry/canFork；
 * 若将其提升为外置最终正文，会把后续工具行全部切进 Collapsible 之外的 assistantFollowingRows，
 * 造成后续内容永久无法折叠。仅允许末尾无执行工作行（或仅余 ExitPlanMode/AskUserQuestion）时外置。
 */
export function hasFollowingExecutionWork(
  rows: readonly AssistantWorkRow[],
  assistantIndex: number,
): boolean {
  for (let index = assistantIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.kind === "toolCall" && !isInteractiveTailTool(row)) return true;
    if (row.kind === "subagent") return true;
    if (row.kind === "reasoning" && row.text.trim().length > 0) return true;
    if (row.kind === "timelineMarker" && row.lane === "assistantWork") return true;
  }
  return false;
}

function isAbnormalTurnEnd(
  header: TurnHeaderRow | undefined,
  sessionPhase: SessionPhase | undefined,
): boolean {
  if (header) {
    return header.state === "completedInterrupted" || header.state === "failed";
  }
  return sessionPhase === "completedInterrupted" || sessionPhase === "error";
}

/**
 * 视觉工作段折叠区默认展开态唯一裁决函数（供 buildConversationTurnWorkSegments 与
 * normalizeRenderUnitPosition 共用，消除重复分支与历史中断轮误展开）。
 *
 * 根因：此前 shouldForceOpenAbnormalHistory 对所有 completedInterrupted/failed 轮次无条件
 * 强制展开，既不区分是否已被后续轮次取代，也不顾及工作段已有 overview 摘要，导致手动停止、
 * 升级重启或压缩中断后整段工作记录在每次打开会话时直接摊开。
 */
export function resolveSegmentHistoryDefaultOpen(options: {
  timelineOnly: boolean;
  isActiveTailSegment: boolean;
  header?: TurnHeaderRow;
  sessionPhase?: SessionPhase;
  overview?: ReturnType<typeof conversationWorkOverview>;
  workStatus?: ConversationTurnWorkStatus;
  segmentCount: number;
  hasVisibleAssistantText: boolean;
  historyRowCount: number;
}): boolean {
  if (options.timelineOnly) return false;
  if (options.overview?.requiresAttention === true) return true;
  // 多步/失败工作段已有折叠头部摘要（“已中断 / 已工作 …”），默认收起按需展开。
  if (options.overview) return false;
  if (!options.isActiveTailSegment) return false;
  if (options.workStatus?.state === "running") return true;
  if (isAbnormalTurnEnd(options.header, options.sessionPhase) && options.historyRowCount <= 1) {
    return true;
  }
  return (
    options.segmentCount === 1 && !options.hasVisibleAssistantText && options.historyRowCount === 1
  );
}

function splitVisualWorkSegments(rows: readonly ConversationRow[]): DraftVisualWorkSegment[] {
  const segments: DraftVisualWorkSegment[] = [];
  let current: DraftVisualWorkSegment = { orderedRows: [] };
  for (const row of rows) {
    if (isUserInputRow(row) && row.guided === true && current.orderedRows.length > 0) {
      segments.push(current);
      current = { orderedRows: [], triggerRow: row };
    }
    current.orderedRows.push(row);
  }
  if (current.orderedRows.length > 0) segments.push(current);
  return segments;
}

function resolveSegmentDurationMs(options: {
  header?: TurnHeaderRow;
  segmentIndex: number;
  triggerRow?: UserInputRow;
  nextTriggerRow?: UserInputRow;
  segmentRunning: boolean;
  segmentCount: number;
  nowMs?: number;
}): number | undefined {
  const fact =
    (options.triggerRow?.entityId
      ? options.header?.workSegments?.find(
          (candidate) => candidate.triggerEntityId === options.triggerRow?.entityId,
        )
      : undefined) ?? options.header?.workSegments?.[options.segmentIndex];
  if (fact?.activeMs !== undefined) return fact.activeMs;
  if (fact?.endedAt !== undefined) return Math.max(0, fact.endedAt - fact.startedAt);
  if (fact && options.segmentRunning && options.nowMs !== undefined) {
    return Math.max(0, options.nowMs - fact.startedAt);
  }
  if (options.segmentCount === 1) {
    return resolveConversationTurnWorkDurationMs(
      options.header,
      { nowMs: options.nowMs },
      options.segmentRunning,
    );
  }
  // 兼容旧 guide snapshot：新 CLI 会下发 workSegments；仅旧数据缺事实时才按
  // guided row 的稳定时间边界恢复，避免刷新后又退回整个 turn 的单一工时。
  const startedAt = options.triggerRow?.createdAt ?? options.header?.startedAt;
  const endedAt = options.nextTriggerRow?.createdAt ?? options.header?.endedAt;
  if (startedAt !== undefined && endedAt !== undefined) return Math.max(0, endedAt - startedAt);
  if (startedAt !== undefined && options.segmentRunning && options.nowMs !== undefined) {
    return Math.max(0, options.nowMs - startedAt);
  }
  return undefined;
}

export function buildConversationTurnWorkSegments(options: {
  key: string;
  header?: TurnHeaderRow;
  sessionPhase?: SessionPhase;
  orderedRows: readonly ConversationRow[];
  assistantTailRows: readonly AssistantWorkRow[];
  latestAssistantTextRow?: AssistantTextRow;
  isRunning: boolean;
  isLastTurn: boolean;
  isInterrupted: boolean;
  timelineOnly: boolean;
  nowMs?: number;
}): ConversationTurnWorkSegment[] {
  const visualDrafts = splitVisualWorkSegments(options.orderedRows);
  const tailRowIds = new Set(options.assistantTailRows.map((row) => row.rowId));
  return visualDrafts.map((segment, segmentIndex) => {
    const segmentAssistantRows = segment.orderedRows.filter(isAssistantWorkRow);
    const segmentTailRows = segmentAssistantRows.filter((row) => tailRowIds.has(row.rowId));
    const segmentFlowRows = segmentAssistantRows.filter((row) => !tailRowIds.has(row.rowId));
    const lastSegmentFlowRow = segmentFlowRows.at(-1);
    const segmentCompleted = segmentIndex < visualDrafts.length - 1 || !options.isRunning;
    const productLatestIndex = options.latestAssistantTextRow
      ? segmentFlowRows.findIndex((row) => row.rowId === options.latestAssistantTextRow?.rowId)
      : -1;
    const productLatestAssistantTextRow =
      productLatestIndex >= 0 && !hasFollowingExecutionWork(segmentFlowRows, productLatestIndex)
        ? segmentFlowRows[productLatestIndex]
        : undefined;
    const visibleAssistantTextRow =
      productLatestAssistantTextRow && isAssistantTextRow(productLatestAssistantTextRow)
        ? productLatestAssistantTextRow
        : segmentCompleted && lastSegmentFlowRow && isAssistantTextRow(lastSegmentFlowRow)
          ? lastSegmentFlowRow
          : undefined;
    const visibleAssistantIndex = visibleAssistantTextRow
      ? segmentFlowRows.findIndex((row) => row.rowId === visibleAssistantTextRow.rowId)
      : -1;
    const segmentHistoryRows = options.timelineOnly
      ? []
      : visibleAssistantIndex < 0
        ? segmentFlowRows
        : segmentFlowRows.slice(0, visibleAssistantIndex);
    const segmentFollowingRows =
      visibleAssistantIndex < 0 ? [] : segmentFlowRows.slice(visibleAssistantIndex + 1);
    const segmentRunning = segmentIndex === visualDrafts.length - 1 && options.isRunning;
    const segmentDurationMs = resolveSegmentDurationMs({
      header: options.header,
      segmentIndex,
      triggerRow: segment.triggerRow,
      nextTriggerRow: visualDrafts[segmentIndex + 1]?.triggerRow,
      segmentRunning,
      segmentCount: visualDrafts.length,
      nowMs: options.nowMs,
    });
    const segmentWorkStatus = resolveConversationTurnWorkStatus(
      options.header,
      segmentFlowRows,
      segmentRunning,
      segmentDurationMs,
      options.isInterrupted && segmentIndex === visualDrafts.length - 1,
    );
    const segmentKey =
      segmentIndex === 0
        ? options.key
        : `${options.key}:guide:${segment.triggerRow?.entityId ?? segment.triggerRow?.rowId ?? segmentIndex}`;
    const flowItems = buildConversationFlowItems({
      orderedRows: segment.orderedRows,
      assistantHistoryRows: segmentHistoryRows,
      assistantFollowingRows: segmentFollowingRows,
      assistantTailRows: segmentTailRows,
      ...(visibleAssistantTextRow ? { visibleAssistantTextRow } : {}),
      ...(options.latestAssistantTextRow
        ? { latestAssistantTextRow: options.latestAssistantTextRow }
        : {}),
      timelineOnly: options.timelineOnly,
    });
    const overview = conversationWorkOverview(segmentHistoryRows);
    return {
      key: segmentKey,
      overview,
      ...(segment.triggerRow ? { triggerRow: segment.triggerRow } : {}),
      flowItems: prepareCuaGroupFlowItems(flowItems, {
        enabled: ENABLE_CUA_TOOL_CALL_GROUPING,
        stageTailIsRunning: segmentRunning,
      }),
      assistantWorkRows: segmentAssistantRows,
      assistantHistoryRows: segmentHistoryRows,
      assistantFollowingRows: segmentFollowingRows,
      assistantHistoryDefaultOpen: resolveSegmentHistoryDefaultOpen({
        timelineOnly: options.timelineOnly,
        isActiveTailSegment: options.isLastTurn && segmentIndex === visualDrafts.length - 1,
        header: options.header,
        sessionPhase: options.sessionPhase,
        overview,
        workStatus: segmentWorkStatus,
        segmentCount: visualDrafts.length,
        hasVisibleAssistantText: visibleAssistantTextRow !== undefined,
        historyRowCount: segmentHistoryRows.length,
      }),
      ...(segmentWorkStatus ? { workStatus: segmentWorkStatus } : {}),
    };
  });
}
