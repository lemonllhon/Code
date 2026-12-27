import type {
  TeamGoal,
  TeamMember,
  TeamMessage,
  TeamRoom,
  TeamRoomListFilter,
  TeamRoomSummary,
} from "@lcode/shared";
import type { SqliteDatabase } from "./sqliteSchema.js";

export function readRoomSummaries(
  db: SqliteDatabase,
  filter?: TeamRoomListFilter,
): TeamRoomSummary[] {
  const clauses: string[] = [];
  const params: string[] = [];
  if (!filter?.includeArchived) clauses.push("r.archived_at IS NULL");
  if (filter?.workspaceKey) {
    clauses.push("r.workspace_key = ?");
    params.push(filter.workspaceKey);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  // 成员和审批分别按房间聚合，避免直接联表后每个成员重复计入每条审批。
  const rows = db
    .prepare(`
    SELECT r.data_json, g.goal_json, msg.seq, msg.data_json AS message_json,
      (SELECT '[' || coalesce(group_concat(m.data_json ORDER BY m.sort_order), '') || ']'
       FROM team_members m WHERE m.room_id = r.room_id) AS members_json,
      (SELECT count(*) FROM team_approvals a
       WHERE a.room_id = r.room_id AND json_extract(a.data_json, '$.status') = 'pending') AS pending_count
    FROM team_rooms r
    LEFT JOIN team_goals g ON g.room_id = r.room_id
    LEFT JOIN team_messages msg ON msg.rowid = (
      SELECT last.rowid FROM team_messages last
      WHERE last.room_id = r.room_id ORDER BY last.seq DESC LIMIT 1
    )
    ${where}
    ORDER BY r.updated_at DESC
  `)
    .all(...params);
  return rows.map((row) => {
    const room = JSON.parse(String(row.data_json)) as TeamRoom;
    const members = JSON.parse(String(row.members_json)) as TeamMember[];
    const goal = row.goal_json ? (JSON.parse(String(row.goal_json)) as TeamGoal) : null;
    const latestMsg = row.message_json
      ? (JSON.parse(String(row.message_json)) as TeamMessage)
      : undefined;
    const activeStage = goal?.stages[goal.currentStageIndex];
    return {
      room,
      members,
      ...(goal ? { activeGoalTitle: goal.title } : {}),
      ...(goal && activeStage
        ? {
            activeGoalStageLabel: `${goal.currentStageIndex + 1}/${goal.stages.length} · ${activeStage.title}`,
          }
        : {}),
      pendingApprovalCount: Number(row.pending_count),
      rateLimitedMemberCount: members.filter((m) => m.status === "rate_limited").length,
      ...(latestMsg
        ? {
            lastMessagePreview: `${latestMsg.senderName}: ${latestMsg.text.slice(0, 80)}`,
            lastMessageAt: latestMsg.createdAt,
          }
        : {}),
      latestSeq: Number(row.seq ?? 0),
    };
  });
}
