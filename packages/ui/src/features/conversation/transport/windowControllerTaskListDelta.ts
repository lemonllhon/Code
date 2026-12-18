import type { LCodeTaskListQuery } from "@lcode/services";
import {
  matchesTaskListMembershipKind,
  type WindowHostControllerTaskRow,
} from "@lcode/shared/lcode-protocol-v4";

export type TaskRowDeltaKind = "heartbeat" | "live_activity" | "structural";

function normalizeRowWithoutActivityHeartbeat(
  row: WindowHostControllerTaskRow,
  ignoreUpdatedAt = false,
) {
  const { lastActivityAt: _ignored, ...activity } = row.activity ?? {};
  return {
    ...row,
    activity: row.activity && activity,
    meta: {
      ...row.meta,
      // 旧索引缺省与显式 false 等价，不能因此驱逐列表或中断心跳合批。
      locked: row.meta.locked || undefined,
      updatedAt: ignoreUpdatedAt ? undefined : row.meta.updatedAt,
    },
  };
}

function isHeartbeatOnlyTaskRowChange(
  previous: WindowHostControllerTaskRow,
  next: WindowHostControllerTaskRow,
): boolean {
  if (
    previous.liveStatus !== next.liveStatus ||
    previous.sourceAvailability !== next.sourceAvailability ||
    previous.membership.pinned !== next.membership.pinned ||
    previous.membership.archived !== next.membership.archived ||
    previous.membership.active !== next.membership.active ||
    previous.meta.updatedAt !== next.meta.updatedAt ||
    previous.meta.status !== next.meta.status ||
    previous.meta.title !== next.meta.title
  ) {
    return false;
  }
  return (
    JSON.stringify(normalizeRowWithoutActivityHeartbeat(previous)) ===
    JSON.stringify(normalizeRowWithoutActivityHeartbeat(next))
  );
}

/**
 * 区分三类任务增量，收敛运行期突发 `window-controller.listTaskList` 风暴：
 * - `heartbeat`：仅刷新 `activity.lastActivityAt`，零驱逐、零通知；
 * - `live_activity`：同一活跃任务仅刷新 `meta.updatedAt` 或 `activity` 细节（不改变 membership、
 *   标题、状态、liveStatus、阶段或在线性），走短窗口合批通知并跳过无关排序/分组缓存；
 * - `structural`：新增/删除或任意结构/状态/阶段切换，微任务立即通知，保持交互即时性。
 */
export function classifyTaskRowDelta(
  previous: WindowHostControllerTaskRow | undefined,
  next: WindowHostControllerTaskRow | undefined,
): { kind: TaskRowDeltaKind; updatedAtOnly: boolean } {
  if (!previous || !next) {
    return { kind: "structural", updatedAtOnly: false };
  }
  if (isHeartbeatOnlyTaskRowChange(previous, next)) {
    return { kind: "heartbeat", updatedAtOnly: false };
  }
  const sameStructure =
    previous.liveStatus === next.liveStatus &&
    previous.sourceAvailability === next.sourceAvailability &&
    previous.membership.pinned === next.membership.pinned &&
    previous.membership.archived === next.membership.archived &&
    previous.membership.active === next.membership.active &&
    previous.meta.status === next.meta.status &&
    previous.meta.title === next.meta.title &&
    previous.meta.unreadAt === next.meta.unreadAt &&
    (previous.meta.locked === true) === (next.meta.locked === true) &&
    previous.activity?.phase === next.activity?.phase &&
    previous.activity?.hasBackgroundWork === next.activity?.hasBackgroundWork;
  if (!sameStructure) {
    return { kind: "structural", updatedAtOnly: false };
  }
  const updatedAtOnly =
    previous.meta.updatedAt !== next.meta.updatedAt &&
    JSON.stringify(normalizeRowWithoutActivityHeartbeat(previous, true)) ===
      JSON.stringify(normalizeRowWithoutActivityHeartbeat(next, true));
  return { kind: "live_activity", updatedAtOnly };
}

function queryContainsWorkspace(
  query: LCodeTaskListQuery,
  address: WindowHostControllerTaskRow["address"],
): boolean {
  const workspaceKey = address.workspaceIdentity?.trim() || address.workspacePath;
  return query.workspaceScopes.some(
    (scope) => (scope.workspaceIdentity?.trim() || scope.workspacePath) === workspaceKey,
  );
}

export function shouldEvictTaskListQuery(
  query: LCodeTaskListQuery,
  address: WindowHostControllerTaskRow["address"],
  previous: WindowHostControllerTaskRow | undefined,
  next: WindowHostControllerTaskRow | undefined,
  deltaClass: { kind: TaskRowDeltaKind; updatedAtOnly: boolean },
): boolean {
  if (!queryContainsWorkspace(query, address)) return false;
  if (deltaClass.kind === "heartbeat") return false;
  if (deltaClass.updatedAtOnly && query.sortBy === "created") {
    // 仅刷新 updatedAt 时，按创建时间排序的列表内容与顺序均不受影响。
    return false;
  }
  // 缺少旧 row 时无法排除它曾属于其他 kind，因此对当前 workspace 保守失效。
  if (!previous) return true;
  return (
    matchesTaskListMembershipKind(previous.membership, query.kind) ||
    (next !== undefined && matchesTaskListMembershipKind(next.membership, query.kind))
  );
}

/**
 * 判断后续快照是否与当前行投影内容等价（仅允许 `activity.lastActivityAt` 心跳差异），
 * 避免启动初始化或重复重同步下发等价快照时无谓清空 queryCache 并触发 listTaskList 突发风暴。
 */
export function isTaskSnapshotEquivalent(
  previousRows: ReadonlyMap<string, WindowHostControllerTaskRow>,
  nextTasks: readonly WindowHostControllerTaskRow[],
  keyOf: (address: WindowHostControllerTaskRow["address"]) => string,
): boolean {
  if (previousRows.size !== nextTasks.length) return false;
  for (const row of nextTasks) {
    const previous = previousRows.get(keyOf(row.address));
    if (!previous || !isHeartbeatOnlyTaskRowChange(previous, row)) {
      return false;
    }
  }
  return true;
}
