import { resolveWorkspaceKey, type TeamCall, type TeamMember, type TeamRoom } from "@lcode/shared";
import type { SqliteDatabase } from "./sqliteSchema.js";
import { writeTeamCall } from "./sqliteTasks.js";

const code = "member_turn_unconfirmed";
const detail = "成员任务跟踪已中断，请查看原任务进度。未重新发送消息。";

/** 只在初始化写事务内运行。租约丢失只代表群窗口不再跟踪，不能据此认定 CLI 已终止。 */
export function recoverDetachedTeamTurns(
  db: SqliteDatabase,
  leases: {
    isClaimed(roomId: string): boolean;
    isTurnActive(roomId: string, memberId?: string): boolean;
  },
) {
  const candidates = db
    .prepare(`
    SELECT r.data_json AS room, m.data_json AS member, s.workspace_key, s.project_json
    FROM team_members m
    JOIN team_rooms r ON r.room_id = m.room_id
    JOIN team_room_sessions s ON s.room_id = m.room_id AND s.member_id = m.member_id
      AND s.part_index = json_extract(r.data_json, '$.partIndex')
      AND s.session_id = json_extract(m.data_json, '$.boundSessionId') AND s.completed = 0
    WHERE json_extract(m.data_json, '$.status') IN ('working', 'awaiting_approval')
      AND r.archived_at IS NULL AND json_extract(r.data_json, '$.archivedAt') IS NULL
      AND json_extract(r.data_json, '$.status') <> 'archived'
      AND COALESCE(json_extract(r.data_json, '$.deletionPending'), 0) = 0
  `)
    .all();
  const touched = new Map<string, TeamRoom>();
  for (const row of candidates) {
    const room = JSON.parse(String(row.room)) as TeamRoom;
    const member = JSON.parse(String(row.member)) as TeamMember;
    const { roomId, project } = room;
    const { memberId, lastFailureSource } = member;
    const bound = JSON.parse(String(row.project_json)) as TeamRoom["project"];
    // 旧工作树最初可能尚无绑定 ID，此时仍由 Host 在查看时核验。已有证据冲突则不能接管。
    if (bound && resolveWorkspaceKey(bound) !== row.workspace_key) continue;
    if (
      project &&
      (resolveWorkspaceKey(project) !== row.workspace_key ||
        (bound && bound.isolation !== project.isolation) ||
        (bound?.executionBindingId &&
          project.executionBindingId &&
          bound.executionBindingId !== project.executionBindingId))
    )
      continue;
    if (leases.isClaimed(roomId) || leases.isTurnActive(roomId, memberId)) continue;
    db.prepare(`
      UPDATE team_members SET data_json = json_remove(json_set(data_json,
        '$.status', 'failed', '$.lastErrorCode', ?, '$.lastErrorMessage', ?), '$.activeTaskSummary')
      WHERE room_id = ? AND member_id = ?
    `).run(code, detail, roomId, memberId);
    // 原邀请、消息 ID、更新时间和同批兄弟结果保持原样，避免恢复旧任务改变断点排序。
    if (lastFailureSource?.kind === "call") {
      const current = db
        .prepare(`
          SELECT data_json FROM team_calls
          WHERE room_id = ? AND call_id = ?
            AND json_extract(data_json, '$.targetMemberId') = ?
            AND json_extract(data_json, '$.status') = 'running'
        `)
        .get(roomId, lastFailureSource.callId, memberId);
      if (current) {
        const call = JSON.parse(String(current.data_json)) as TeamCall;
        writeTeamCall(db, {
          ...call,
          roomId,
          callId: lastFailureSource.callId,
          status: "failed",
          errorCode: code,
          errorMessage: detail,
        });
      }
    }
    touched.set(roomId, room);
  }
  for (const [roomId, room] of touched) {
    // 只认当前成员绑定的审批，过往分段的待批不能继续锁住当前分段。
    const pending = db
      .prepare(`
      SELECT 1 FROM team_approvals a JOIN team_members m ON a.room_id = m.room_id
        AND json_extract(a.data_json, '$.memberId') = m.member_id
        AND json_extract(a.data_json, '$.childSessionId') = json_extract(m.data_json, '$.boundSessionId')
      WHERE a.room_id = ? AND json_extract(a.data_json, '$.status') = 'pending' LIMIT 1
    `)
      .get(roomId);
    let status = room.status;
    if (pending) status = "paused_approval";
    else if ((status === "running" || status === "paused_approval") && !leases.isTurnActive(roomId))
      status = "idle";
    db.prepare(`
      UPDATE team_rooms SET revision = revision+1,
        data_json = json_set(data_json, '$.status', ?, '$.revision', revision+1)
      WHERE room_id = ?
    `).run(status, roomId);
  }
}
