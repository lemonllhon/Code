import {
  DELIVERY_PROFILES,
  PROTOCOL_V4_LIMITS,
  type ConversationRow,
  type DeliveryProfileName,
} from "@lcode/shared/lcode-protocol-v4";
import {
  getWireSnapshot,
  getWireSnapshotForProfile,
  measureWireSnapshotBytes,
} from "./conversation-topic-queries.js";
import type { ConversationTopicState } from "./conversation-topic-state.js";

export function getWireSnapshotRows(
  state: Pick<ConversationTopicState, "projection">,
  deliveryProfile: DeliveryProfileName = "replayable",
): ConversationRow[] {
  return getWireSnapshotForProfile(state, DELIVERY_PROFILES[deliveryProfile]).rows.window;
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
