import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";
import type { ConversationEditTarget, ProductProjectionState } from "./product-projection-state.js";

export interface HistoricalPrefixChunk {
  readonly rows: ConversationRow[];
  readonly messageIdByRowId: ReadonlyMap<number, string>;
  readonly outputContinuationRowIdByMessageId: ReadonlyMap<string, number>;
  readonly entityIdByRowId: ReadonlyMap<number, string>;
  readonly editTargetByEntityId: ReadonlyMap<string, ConversationEditTarget>;
  readonly turnHeaderRowIdByTurnId: ReadonlyMap<string, number>;
  readonly nonRewindableFileChangeTurnIds?: ReadonlySet<string>;
  readonly toolRowIdByCallId: ReadonlyMap<string, number>;
  readonly subagentRowIdByAgentId: ReadonlyMap<string, number>;
  readonly hookRowIdByInvocationId: ReadonlyMap<string, number>;
  readonly compactMarkerRowIdByOperationId: ReadonlyMap<string, number>;
  readonly goalVerifyMarkerRowIdByLifecycleKey: ReadonlyMap<string, number>;
  readonly stableCompactCoverageBoundaryRowId: number | null;
}

type ExtractPrefixHost = Pick<
  ProductProjectionState,
  | "snapshot"
  | "messageIdByRowId"
  | "outputContinuationRowIdByMessageId"
  | "entityIdByRowId"
  | "editTargetByEntityId"
  | "turnHeaderRowIdByTurnId"
  | "nonRewindableFileChangeTurnIds"
  | "toolRowIdByCallId"
  | "subagentRowIdByAgentId"
  | "hookRowIdByInvocationId"
  | "compactMarkerRowIdByOperationId"
  | "goalVerifyMarkerRowIdByLifecycleKey"
  | "stableCompactCoverageBoundaryRowId"
>;

type PrependPrefixHost = Pick<
  ProductProjectionState,
  | "snapshot"
  | "rowIndexById"
  | "messageIdByRowId"
  | "outputContinuationRowIdByMessageId"
  | "entityIdByRowId"
  | "editTargetByEntityId"
  | "turnHeaderRowIdByTurnId"
  | "nonRewindableFileChangeTurnIds"
  | "toolRowIdByCallId"
  | "subagentRowIdByAgentId"
  | "hookRowIdByInvocationId"
  | "compactMarkerRowIdByOperationId"
  | "goalVerifyMarkerRowIdByLifecycleKey"
  | "stableCompactCoverageBoundaryRowId"
>;

function stripLatestOnlyActions(row: ConversationRow): ConversationRow {
  if (!row.actions) return row;
  if (!row.actions.canEdit && !row.actions.canRetry) return row;
  const nextActions = { ...row.actions };
  delete nextActions.canEdit;
  delete nextActions.canRetry;
  const hasRemainingAction = Object.values(nextActions).some((value) => value !== undefined);
  if (!hasRemainingAction) {
    const rest = { ...row };
    delete rest.actions;
    return rest;
  }
  return { ...row, actions: nextActions };
}

function remapRowIdMapValues(
  source: ReadonlyMap<string, number>,
  rowIdMap: ReadonlyMap<number, number>,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const [key, oldRowId] of source) {
    const nextRowId = rowIdMap.get(oldRowId);
    if (nextRowId !== undefined) result.set(key, nextRowId);
  }
  return result;
}

function remapRowIdMapKeys(
  source: ReadonlyMap<number, string>,
  rowIdMap: ReadonlyMap<number, number>,
): Map<number, string> {
  const result = new Map<number, string>();
  for (const [oldRowId, value] of source) {
    const nextRowId = rowIdMap.get(oldRowId);
    if (nextRowId !== undefined) result.set(nextRowId, value);
  }
  return result;
}

/**
 * 从临时分块投影中提取历史前缀行并重映射到严格递增目标区间 `[baseRowId, baseRowId + rows.length - 1]`。
 * 历史分块永远不承担 latest-only 的 `canEdit` / `canRetry`，同时完整保留 `canFork`、
 * `canRewindFiles`、`canFeedback` 及全部 `rowId <-> messageId / entityId / turnHeader` 索引。
 */
export function extractHistoricalPrefixChunk(
  host: ExtractPrefixHost,
  baseRowId: number,
): HistoricalPrefixChunk {
  const sourceRows = host.snapshot.rows.window;
  const rowIdMap = new Map<number, number>();
  const rows: ConversationRow[] = [];
  for (let index = 0; index < sourceRows.length; index += 1) {
    const original = sourceRows[index]!;
    const nextRowId = baseRowId + index;
    rowIdMap.set(original.rowId, nextRowId);
    const cleaned = stripLatestOnlyActions(original);
    rows.push(cleaned.rowId === nextRowId ? cleaned : { ...cleaned, rowId: nextRowId });
  }
  const stableCompactCoverageBoundaryRowId =
    host.stableCompactCoverageBoundaryRowId !== null
      ? (rowIdMap.get(host.stableCompactCoverageBoundaryRowId) ?? null)
      : null;
  return {
    rows,
    messageIdByRowId: remapRowIdMapKeys(host.messageIdByRowId, rowIdMap),
    outputContinuationRowIdByMessageId: remapRowIdMapValues(
      host.outputContinuationRowIdByMessageId,
      rowIdMap,
    ),
    entityIdByRowId: remapRowIdMapKeys(host.entityIdByRowId, rowIdMap),
    editTargetByEntityId: new Map(host.editTargetByEntityId),
    turnHeaderRowIdByTurnId: remapRowIdMapValues(host.turnHeaderRowIdByTurnId, rowIdMap),
    nonRewindableFileChangeTurnIds: new Set(host.nonRewindableFileChangeTurnIds),
    toolRowIdByCallId: remapRowIdMapValues(host.toolRowIdByCallId, rowIdMap),
    subagentRowIdByAgentId: remapRowIdMapValues(host.subagentRowIdByAgentId, rowIdMap),
    hookRowIdByInvocationId: remapRowIdMapValues(host.hookRowIdByInvocationId, rowIdMap),
    compactMarkerRowIdByOperationId: remapRowIdMapValues(
      host.compactMarkerRowIdByOperationId,
      rowIdMap,
    ),
    goalVerifyMarkerRowIdByLifecycleKey: remapRowIdMapValues(
      host.goalVerifyMarkerRowIdByLifecycleKey,
      rowIdMap,
    ),
    stableCompactCoverageBoundaryRowId,
  };
}

function mergeMissing<K, V>(target: Map<K, V>, incoming: ReadonlyMap<K, V>): void {
  for (const [key, value] of incoming) {
    if (!target.has(key)) target.set(key, value);
  }
}

/**
 * 把按需加载的历史分块原地前插到当前权威投影前面，不修改 `seq / revision / logEpoch`，
 * 也不变动任何既有尾窗行的 `rowId`。
 */
export function prependHistoricalPrefixChunk(
  host: PrependPrefixHost,
  chunk: HistoricalPrefixChunk,
): void {
  if (chunk.rows.length === 0) return;
  const existingRows = host.snapshot.rows.window;
  const mergedRows = [...chunk.rows, ...existingRows];
  host.snapshot = {
    ...host.snapshot,
    rows: {
      window: mergedRows,
      totalCount: mergedRows.length,
      firstRowId: mergedRows[0]?.rowId ?? null,
    },
  };
  const nextIndex = new Map<number, number>();
  for (let index = 0; index < mergedRows.length; index += 1) {
    nextIndex.set(mergedRows[index]!.rowId, index);
  }
  host.rowIndexById = nextIndex;
  mergeMissing(host.messageIdByRowId, chunk.messageIdByRowId);
  mergeMissing(host.outputContinuationRowIdByMessageId, chunk.outputContinuationRowIdByMessageId);
  mergeMissing(host.entityIdByRowId, chunk.entityIdByRowId);
  mergeMissing(host.editTargetByEntityId, chunk.editTargetByEntityId);
  mergeMissing(host.turnHeaderRowIdByTurnId, chunk.turnHeaderRowIdByTurnId);
  for (const turnId of chunk.nonRewindableFileChangeTurnIds ?? []) {
    host.nonRewindableFileChangeTurnIds.add(turnId);
  }
  mergeMissing(host.toolRowIdByCallId, chunk.toolRowIdByCallId);
  mergeMissing(host.subagentRowIdByAgentId, chunk.subagentRowIdByAgentId);
  mergeMissing(host.hookRowIdByInvocationId, chunk.hookRowIdByInvocationId);
  mergeMissing(host.compactMarkerRowIdByOperationId, chunk.compactMarkerRowIdByOperationId);
  mergeMissing(host.goalVerifyMarkerRowIdByLifecycleKey, chunk.goalVerifyMarkerRowIdByLifecycleKey);
  if (
    host.stableCompactCoverageBoundaryRowId === null &&
    chunk.stableCompactCoverageBoundaryRowId !== null
  ) {
    host.stableCompactCoverageBoundaryRowId = chunk.stableCompactCoverageBoundaryRowId;
  }
}
