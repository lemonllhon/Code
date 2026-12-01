import {
  DELIVERY_PROFILES,
  PROTOCOL_V4_LIMITS,
  filterConversationRowsForProfile,
  type ConversationRow,
  type DeliveryProfileName,
  type ToolCallRow,
  type V4ConversationPlansResult,
} from "@lcode/shared/lcode-protocol-v4";
import {
  getPlans,
  getWireSnapshot,
  getWireSnapshotForProfile,
  measureWireSnapshotBytes,
} from "./conversation-topic-queries.js";
import type { ConversationTopicState } from "./conversation-topic-state.js";

export function getWireSnapshotRows(
  state: Pick<ConversationTopicState, "projection" | "deferredOlderHistory">,
  deliveryProfile: DeliveryProfileName = "replayable",
): ConversationRow[] {
  return getWireSnapshotForProfile(state, DELIVERY_PROFILES[deliveryProfile]).rows.window;
}

function countVisibleRowsBeforeCursor(
  rows: readonly ConversationRow[],
  deliveryProfile: DeliveryProfileName,
  beforeRowId?: number,
): number {
  const visible = filterConversationRowsForProfile(rows, DELIVERY_PROFILES[deliveryProfile]);
  if (beforeRowId === undefined) return visible.length;
  let low = 0;
  let high = visible.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (visible[mid]!.rowId < beforeRowId) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * 尾窗冷加载场景下，确保 `rowsRange` 游标前方已物化足够的可见行。
 * 若等待期间发生 rehydrate 换代，则放弃过期分块，不污染新投影。
 */
export async function ensureOlderRowsForRange(
  state: Pick<
    ConversationTopicState,
    "deferredOlderHistory" | "logEpoch" | "projection" | "topic" | "wireSnapshotBytesUpperBound"
  >,
  params: { beforeRowId?: number; limit: number },
  deliveryProfile: DeliveryProfileName = "replayable",
): Promise<boolean> {
  const controller = state.deferredOlderHistory;
  if (!controller?.hasRemaining()) return false;
  const targetCount = Math.max(1, Math.min(params.limit, PROTOCOL_V4_LIMITS.rowsRangeMaxLimit));
  let loadedAny = false;
  while (controller.hasRemaining()) {
    if (state.deferredOlderHistory !== controller) return false;
    const window = state.projection.getSnapshot().rows.window;
    const available = countVisibleRowsBeforeCursor(window, deliveryProfile, params.beforeRowId);
    if (available >= targetCount) break;
    const currentFloorRowId = window[0]?.rowId ?? Number.MAX_SAFE_INTEGER;
    const chunk = await controller.loadNextChunk(currentFloorRowId);
    if (state.deferredOlderHistory !== controller) return false;
    if (!chunk) break;
    if (chunk.rows.length > 0) {
      state.projection.prependHistoricalPrefixChunk(chunk);
      loadedAny = true;
    }
  }
  if (loadedAny) {
    state.wireSnapshotBytesUpperBound = measureWireSnapshotBytes(state, getWireSnapshot(state));
  }
  return loadedAny;
}

/**
 * 尾窗冷订阅首帧交付前兜底：确保 replayable 与 continuous 至少具备 60 行可见尾窗（除非历史更短），
 * 使冷首帧与全量物化的尾窗内容完全一致。
 */
export async function ensureInitialTailWindowSufficient(
  state: Pick<
    ConversationTopicState,
    "deferredOlderHistory" | "logEpoch" | "projection" | "topic" | "wireSnapshotBytesUpperBound"
  >,
): Promise<boolean> {
  if (!state.deferredOlderHistory?.hasRemaining()) return false;
  return ensureOlderRowsForRange(
    state,
    { limit: PROTOCOL_V4_LIMITS.snapshotTailWindowRows },
    "replayable",
  );
}

/**
 * 在存在未物化更早历史时，按需捞取历史 `ExitPlanMode` 消息并合并到终态计划目录。
 */
export async function getPlansWithDeferredHistory(
  state: Pick<ConversationTopicState, "deferredOlderHistory" | "logEpoch" | "projection">,
): Promise<V4ConversationPlansResult> {
  const controller = state.deferredOlderHistory;
  const current = getPlans(state);
  if (!controller?.hasRemaining()) return current;
  const olderPlans = await controller.loadOlderPlans();
  if (state.deferredOlderHistory !== controller) return getPlans(state);
  if (olderPlans.length === 0) return getPlans(state);
  const latest = getPlans(state);
  const seenToolCallIds = new Set(latest.plans.map((row) => row.toolCallId));
  const merged: ToolCallRow[] = [...latest.plans];
  for (const plan of olderPlans) {
    if (seenToolCallIds.has(plan.toolCallId)) continue;
    seenToolCallIds.add(plan.toolCallId);
    merged.push(plan);
  }
  merged.sort((left, right) => right.createdAt - left.createdAt || right.rowId - left.rowId);
  return {
    ...latest,
    plans: merged,
  };
}

/**
 * 为给定的会话行（rowsRange 分页结果或首帧尾窗）按需补齐尚未物化的历史文件变更摘要。
 *
 * - 只处理仍有 pending checkpoint 的 turnHeader 行；
 * - 若等待磁盘读取期间发生 rehydrate 换代，则放弃过期结果，避免污染新投影；
 * - 只要传入行中存在待补齐目标（含与并发 rowsRange 共享单飞的场景），即返回 true，
 *   由调用方重新读取最新窗口，保证返回页绝不残留占位计数。
 */
export async function ensureDeferredFileChangeSummariesForRows(
  state: Pick<
    ConversationTopicState,
    | "deferredFileChangeHydrator"
    | "logEpoch"
    | "projection"
    | "topic"
    | "wireSnapshotBytesUpperBound"
  >,
  rows: readonly ConversationRow[],
): Promise<boolean> {
  const hydrator = state.deferredFileChangeHydrator;
  if (!hydrator?.hasPending()) return false;

  const targets: Array<{ rowId: number; messageId: string }> = [];
  for (const row of rows) {
    if (row.kind !== "turnHeader") continue;
    if (hydrator.hasPendingMessageId(row.turnId)) {
      targets.push({ rowId: row.rowId, messageId: row.turnId });
      continue;
    }
    if (!row.fileChanges) continue;
    const messageId = state.projection
      .getMessageIdsForTurnRow(row.rowId)
      .find((candidate) => hydrator.hasPendingMessageId(candidate));
    if (messageId) {
      targets.push({ rowId: row.rowId, messageId });
    }
  }
  if (targets.length === 0) return false;

  const resolved = await hydrator.resolveMessageIds(targets.map((target) => target.messageId));
  // 防止异步读盘期间 publisher 已 rehydrate 换代导致把旧 epoch 的摘要写入新投影。
  if (state.deferredFileChangeHydrator !== hydrator) return false;

  const updatedRowIds = state.projection.hydrateDeferredTurnFileChanges(
    targets.map(({ rowId, messageId }) => ({
      rowId,
      summary: resolved.get(messageId) ?? null,
    })),
  );
  for (const { messageId } of targets) {
    hydrator.markApplied(messageId);
  }
  if (updatedRowIds.length > 0) {
    const window = state.projection.getSnapshot().rows.window;
    const tailStartIndex = Math.max(0, window.length - PROTOCOL_V4_LIMITS.snapshotTailWindowRows);
    const tailMinRowId = window[tailStartIndex]?.rowId;
    if (tailMinRowId !== undefined && updatedRowIds.some((rowId) => rowId >= tailMinRowId)) {
      state.wireSnapshotBytesUpperBound = measureWireSnapshotBytes(state, getWireSnapshot(state));
    }
  }
  return true;
}
