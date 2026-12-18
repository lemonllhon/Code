import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveWorkspaceKey } from "@lcode/shared";

export interface TaskIndexTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}

type TaskStateErrorCode =
  | "TASK_NOT_INDEXED"
  | "TASK_NOT_ACTIVE"
  | "TASK_LOCKED"
  | "TASK_CLEANUP_PENDING";

export class TaskIndexStateError extends Error {
  constructor(
    readonly code: TaskStateErrorCode,
    taskId: string,
  ) {
    const reasons: Record<TaskStateErrorCode, string> = {
      TASK_NOT_INDEXED: "task index 中不存在 task",
      TASK_NOT_ACTIVE: "任务不是活动任务",
      TASK_LOCKED: "任务已上锁，请先解锁",
      TASK_CLEANUP_PENDING: "任务清理尚未确认，请重试删除以完成清理",
    };
    super(`${reasons[code]}: ${taskId}`);
  }
}

export function assertTaskIndexTarget(target: TaskIndexTarget): void {
  if (
    typeof target.workspacePath !== "string" ||
    !target.workspacePath.trim() ||
    typeof target.taskId !== "string" ||
    !target.taskId.trim() ||
    (target.workspaceIdentity !== undefined && typeof target.workspaceIdentity !== "string")
  ) {
    throw new TypeError("清理或锁定任务需要明确的 workspace 与 taskId");
  }
}

export function taskIndexTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = write();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function assertNoTaskCleanup(db: DatabaseSync, target: TaskIndexTarget): void {
  if (
    db
      .prepare("SELECT 1 FROM task_cleanup_intents WHERE workspace_key=? AND task_id=?")
      .get(resolveWorkspaceKey(target), target.taskId)
  ) {
    throw new TaskIndexStateError("TASK_CLEANUP_PENDING", target.taskId);
  }
}

/** inspect 不持有意图；admit 仅在即将向 CLI 发出物理删除时写入，不能跨 await 持有 SQLite 写锁。 */
export function checkTaskCleanup(
  db: DatabaseSync,
  target: TaskIndexTarget,
  archivedOnly: boolean,
  phase: "inspect" | "admit",
  dispatchId?: string,
): boolean {
  assertTaskIndexTarget(target);
  const key = resolveWorkspaceKey(target);
  const check = () => {
    const row = db
      .prepare("SELECT locked, archived, deleted FROM tasks WHERE workspace_key=? AND task_id=?")
      .get(key, target.taskId);
    if (archivedOnly && (!row || row.archived !== 1 || row.deleted === 1 || row.locked === 1))
      return false;
    if (row?.locked === 1) throw new TaskIndexStateError("TASK_LOCKED", target.taskId);
    if (phase === "admit") {
      // 同一目标可由多个 Host 重试。每次派发独立占位，明确未执行的回执不能释放其它意图。
      db.prepare(
        "INSERT INTO task_cleanup_intents(workspace_key,task_id,dispatch_id) VALUES(?,?,?)",
      ).run(key, target.taskId, dispatchId ?? randomUUID());
    }
    return true;
  };
  return phase === "admit" ? taskIndexTransaction(db, check) : check();
}
