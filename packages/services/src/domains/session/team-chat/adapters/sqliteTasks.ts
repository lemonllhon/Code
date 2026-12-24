import type { TeamCall, TeamTask } from "@lcode/shared";
import type { SqliteDatabase } from "./sqliteSchema.js";

const taskStatus = {
  queued: "active",
  running: "active",
  done: "done",
  rate_limited: "blocked",
  failed: "blocked",
  paused: "blocked",
  cancelled: "cancelled",
} satisfies Record<TeamCall["status"], TeamTask["status"]>;

export function writeTeamTask(db: SqliteDatabase, task: TeamTask): TeamTask {
  db.prepare(
    "INSERT OR REPLACE INTO team_tasks (room_id, task_id, updated_at, data_json) VALUES (?, ?, ?, ?)",
  ).run(task.roomId, task.taskId, task.updatedAt, JSON.stringify(task));
  return task;
}

/** 原委派与手动重试可能同时结算，只有写入最后一项的事务取得汇总权。 */
export function finishTeamCall(db: SqliteDatabase, call: TeamCall): boolean {
  const { roomId, callId, batchId, attempt } = call;
  // 过期结果和已经完成的回调都不能覆盖新尝试或再次触发汇总。
  const current = db
    .prepare(`
    SELECT 1 FROM team_calls WHERE room_id = ? AND call_id = ?
      AND json_extract(data_json, '$.batchId') = ?
      AND json_extract(data_json, '$.attempt') = ?
      AND json_extract(data_json, '$.status') = 'running'
  `)
    .get(roomId, callId, batchId, attempt);
  if (!current || call.status !== "done") return false;
  writeTeamCall(db, call);
  return !db
    .prepare(`
    SELECT 1 FROM team_calls WHERE room_id = ?
      AND json_extract(data_json, '$.batchId') = ?
      AND json_extract(data_json, '$.status') <> 'done' LIMIT 1
  `)
    .get(roomId, batchId);
}

/** 仅在已有写事务内调用。等待整批结束会导致先失败和重试中的成员长时间显示旧状态。 */
export function writeTeamCall(db: SqliteDatabase, call: TeamCall, taskTitle?: string): TeamCall {
  db.prepare(
    "INSERT OR REPLACE INTO team_calls (room_id, call_id, started_at, data_json) VALUES (?, ?, ?, ?)",
  ).run(call.roomId, call.callId, call.startedAt, JSON.stringify(call));

  const taskId = `task_${call.callId}`;
  const row = db
    .prepare("SELECT data_json FROM team_tasks WHERE room_id = ? AND task_id = ?")
    .get(call.roomId, taskId);
  // 重试与中断恢复复用原卡，保留人工改过的标题、进度和备注。旧库缺卡时按原委派补齐。
  const previous = row ? (JSON.parse(String(row.data_json)) as TeamTask) : undefined;
  writeTeamTask(db, {
    ...(previous ?? {
      title: taskTitle ?? call.goal.slice(0, 120),
      notes: [],
      createdAt: call.startedAt,
    }),
    taskId,
    roomId: call.roomId,
    ownerMemberId: call.targetMemberId,
    status: taskStatus[call.status],
    ...(call.resultSummary ? { resultSummary: call.resultSummary.slice(0, 2000) } : {}),
    updatedAt: Math.max(previous?.updatedAt ?? 0, call.endedAt ?? call.startedAt),
  });
  return call;
}
