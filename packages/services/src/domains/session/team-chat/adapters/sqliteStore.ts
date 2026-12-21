import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type {
  TeamApproval,
  TeamCall,
  TeamGoal,
  TeamMember,
  TeamMemoryEntry,
  TeamMessage,
  TeamRoom,
  TeamRoomListFilter,
  TeamRoomSnapshot,
  TeamRoomSummary,
  TeamTask,
} from "@lcode/shared";
import { registerHiddenInternalSessionId } from "#src/domains/session/agent-host/hiddenInternalSessions.js";
import type { TeamChatStorePort, TeamSessionRecord } from "../app/ports.js";
import { TEAM_CHAT_SCHEMA_SQL, teamWrite, type SqliteDatabase } from "./sqliteSchema.js";
import { TeamSessionHistory } from "./sqliteSessionHistory.js";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => SqliteDatabase;
};

function parseJson<T>(raw: unknown): T {
  return JSON.parse(String(raw)) as T;
}

export class TeamChatSqliteStore implements TeamChatStorePort {
  private readonly db: SqliteDatabase;
  private readonly sessions: TeamSessionHistory;
  private closed = false;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(
      process.platform === "win32" ? "PRAGMA journal_mode = DELETE;" : "PRAGMA journal_mode = WAL;",
    );
    this.db.exec(TEAM_CHAT_SCHEMA_SQL);
    this.sessions = new TeamSessionHistory(this.db);
  }

  hasBoundSessionId(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  listRoomSessions(roomId: string): TeamSessionRecord[] {
    return this.sessions.list(roomId);
  }

  assertRoomSessionOwnership(roomId: string): void {
    this.sessions.assertOwnership(roomId);
  }

  tryEnterRoomTurn(roomId: string, memberId: string): (() => void) | undefined {
    if (this.closed) return undefined;
    const leave = this.sessions.tryEnter(roomId, memberId);
    if (!leave) return undefined;
    return () => {
      if (!this.closed) leave();
    };
  }

  isRoomDeletionClaimed(roomId: string): boolean {
    return this.sessions.isClaimed(roomId);
  }

  isRoomTurnActive(roomId: string, memberId?: string): boolean {
    return this.sessions.isTurnActive(roomId, memberId);
  }

  claimRoomDeletion(roomId: string): void {
    this.sessions.claim(roomId);
  }

  releaseRoomDeletion(roomId: string): void {
    if (!this.closed) this.sessions.release(roomId);
  }

  beginRoomDeletion(
    roomId: string,
    validate: (room: TeamRoom, sessions: TeamSessionRecord[]) => void,
  ): void {
    this.sessions.begin(roomId, validate);
  }

  markRoomSessionDeleted(record: TeamSessionRecord): void {
    this.sessions.markCompleted(record);
  }

  getRoom(roomId: string): TeamRoom | null {
    const row = this.db.prepare("SELECT data_json FROM team_rooms WHERE room_id = ?").get(roomId);
    return row ? parseJson<TeamRoom>(row.data_json) : null;
  }

  listRooms(filter?: TeamRoomListFilter): TeamRoomSummary[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (!filter?.includeArchived) {
      clauses.push("archived_at IS NULL");
    }
    if (filter?.workspaceKey) {
      clauses.push("workspace_key = ?");
      params.push(filter.workspaceKey);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT data_json FROM team_rooms ${where} ORDER BY updated_at DESC`)
      .all(...params);
    return rows.map((row) => {
      const room = parseJson<TeamRoom>(row.data_json);
      const members = this.listMembers(room.roomId);
      const { goal } = this.getGoalState(room.roomId);
      const approvals = this.listApprovals(room.roomId);
      const latestMsgRow = this.db
        .prepare(
          "SELECT seq, created_at, data_json FROM team_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1",
        )
        .get(room.roomId);
      const latestMsg = latestMsgRow ? parseJson<TeamMessage>(latestMsgRow.data_json) : undefined;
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
        pendingApprovalCount: approvals.filter((a) => a.status === "pending").length,
        rateLimitedMemberCount: members.filter((m) => m.status === "rate_limited").length,
        ...(latestMsg
          ? {
              lastMessagePreview: `${latestMsg.senderName}: ${latestMsg.text.slice(0, 80)}`,
              lastMessageAt: latestMsg.createdAt,
            }
          : {}),
        latestSeq: latestMsgRow ? Number(latestMsgRow.seq) : 0,
      };
    });
  }

  createRoom(room: TeamRoom, members: readonly TeamMember[]): TeamRoomSnapshot {
    teamWrite(this.db, () => {
      this.db
        .prepare(
          "INSERT INTO team_rooms (room_id, workspace_key, archived_at, revision, updated_at, data_json) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          room.roomId,
          room.project?.workspaceKey ?? null,
          room.archivedAt ?? null,
          room.revision,
          room.updatedAt,
          JSON.stringify(room),
        );
      const insertMember = this.db.prepare(
        "INSERT INTO team_members (room_id, member_id, sort_order, data_json) VALUES (?, ?, ?, ?)",
      );
      members.forEach((member, idx) => {
        insertMember.run(room.roomId, member.memberId, idx, JSON.stringify(member));
        this.sessions.bind(room, member);
      });
    });
    for (const member of members) registerHiddenInternalSessionId(member.boundSessionId);
    return this.getRoomSnapshot(room.roomId)!;
  }

  updateRoom(room: TeamRoom): TeamRoom {
    const next: TeamRoom = { ...room, revision: room.revision + 1 };
    const changed = this.db
      .prepare(
        "UPDATE team_rooms SET workspace_key = ?, archived_at = ?, revision = ?, updated_at = ?, data_json = ? WHERE room_id = ? AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0",
      )
      .run(
        next.project?.workspaceKey ?? null,
        next.archivedAt ?? null,
        next.revision,
        next.updatedAt,
        JSON.stringify(next),
        next.roomId,
      );
    if (!changed.changes) throw new Error("Team room missing or deletion pending");
    return next;
  }

  deleteRoom(roomId: string): boolean {
    return this.sessions.finish(roomId);
  }

  upsertMember(roomId: string, member: TeamMember): TeamMember {
    teamWrite(this.db, () => {
      this.db
        .prepare(`
        INSERT INTO team_members (room_id, member_id, sort_order, data_json)
        VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM team_members WHERE room_id = ?), ?)
        ON CONFLICT(room_id,member_id) DO UPDATE SET data_json = excluded.data_json
      `)
        .run(roomId, member.memberId, roomId, JSON.stringify(member));
      if (member.boundSessionId) this.sessions.bind(this.getRoom(roomId)!, member);
    });
    registerHiddenInternalSessionId(member.boundSessionId);
    return member;
  }

  deleteMember(roomId: string, memberId: string): void {
    this.db
      .prepare(`DELETE FROM team_members WHERE room_id = ? AND member_id = ?
        AND EXISTS (SELECT 1 FROM team_rooms WHERE room_id = team_members.room_id
          AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0)`)
      .run(roomId, memberId);
  }

  listMembers(roomId: string): TeamMember[] {
    return this.db
      .prepare("SELECT data_json FROM team_members WHERE room_id = ? ORDER BY sort_order ASC")
      .all(roomId)
      .map((row) => parseJson<TeamMember>(row.data_json));
  }

  appendMessage(roomId: string, message: Omit<TeamMessage, "seq">): TeamMessage {
    return teamWrite(this.db, () => {
      const seqRow = this.db
        .prepare(
          "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM team_messages WHERE room_id = ?",
        )
        .get(roomId);
      const seq = Number(seqRow?.next_seq ?? 1);
      const full: TeamMessage = { ...message, seq };
      this.db
        .prepare(
          "INSERT INTO team_messages (room_id, seq, message_id, created_at, data_json) VALUES (?, ?, ?, ?, ?)",
        )
        .run(roomId, seq, full.messageId, full.createdAt, JSON.stringify(full));
      const room = this.getRoom(roomId);
      if (room) {
        this.updateRoom({ ...room, updatedAt: Math.max(room.updatedAt, full.createdAt) });
      }
      return full;
    });
  }

  listMessages(roomId: string, afterSeq = 0): TeamMessage[] {
    return this.db
      .prepare("SELECT data_json FROM team_messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC")
      .all(roomId, afterSeq)
      .map((row) => parseJson<TeamMessage>(row.data_json));
  }

  upsertCall(call: TeamCall): TeamCall {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_calls (room_id, call_id, started_at, data_json) VALUES (?, ?, ?, ?)",
      )
      .run(call.roomId, call.callId, call.startedAt, JSON.stringify(call));
    return call;
  }

  listCalls(roomId: string): TeamCall[] {
    return this.db
      .prepare("SELECT data_json FROM team_calls WHERE room_id = ? ORDER BY started_at ASC")
      .all(roomId)
      .map((row) => parseJson<TeamCall>(row.data_json));
  }

  upsertGoal(roomId: string, goal: TeamGoal | null, pastGoals: readonly TeamGoal[]): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_goals (room_id, goal_json, past_goals_json) VALUES (?, ?, ?)",
      )
      .run(roomId, goal ? JSON.stringify(goal) : null, JSON.stringify(pastGoals.slice(-5)));
  }

  getGoalState(roomId: string): { goal: TeamGoal | null; pastGoals: TeamGoal[] } {
    const row = this.db
      .prepare("SELECT goal_json, past_goals_json FROM team_goals WHERE room_id = ?")
      .get(roomId);
    if (!row) return { goal: null, pastGoals: [] };
    return {
      goal: row.goal_json ? parseJson<TeamGoal>(row.goal_json) : null,
      pastGoals: row.past_goals_json ? parseJson<TeamGoal[]>(row.past_goals_json) : [],
    };
  }

  upsertTask(task: TeamTask): TeamTask {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_tasks (room_id, task_id, updated_at, data_json) VALUES (?, ?, ?, ?)",
      )
      .run(task.roomId, task.taskId, task.updatedAt, JSON.stringify(task));
    return task;
  }

  listTasks(roomId: string): TeamTask[] {
    return this.db
      .prepare("SELECT data_json FROM team_tasks WHERE room_id = ? ORDER BY updated_at DESC")
      .all(roomId)
      .map((row) => parseJson<TeamTask>(row.data_json));
  }

  upsertMemory(entry: TeamMemoryEntry): TeamMemoryEntry {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_memories (memory_id, scope, scope_key, updated_at, data_json) VALUES (?, ?, ?, ?, ?)",
      )
      .run(entry.memoryId, entry.scope, entry.scopeKey, entry.updatedAt, JSON.stringify(entry));
    return entry;
  }

  deleteMemory(memoryId: string): boolean {
    const res = this.db
      .prepare(`DELETE FROM team_memories WHERE memory_id = ?
      AND (scope <> 'group' OR EXISTS (SELECT 1 FROM team_rooms WHERE room_id = team_memories.scope_key
        AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0))`)
      .run(memoryId);
    return Number(res.changes) > 0;
  }

  listMemories(roomId: string, roleNames?: readonly string[]): TeamMemoryEntry[] {
    const groupRows = this.db
      .prepare(
        "SELECT data_json FROM team_memories WHERE scope = 'group' AND scope_key = ? ORDER BY updated_at DESC",
      )
      .all(roomId)
      .map((row) => parseJson<TeamMemoryEntry>(row.data_json));
    const roles = (roleNames ?? []).filter(Boolean);
    if (roles.length === 0) return groupRows;
    const placeholders = roles.map(() => "?").join(", ");
    const roleRows = this.db
      .prepare(
        `SELECT data_json FROM team_memories WHERE scope = 'role' AND scope_key IN (${placeholders}) ORDER BY updated_at DESC`,
      )
      .all(...roles)
      .map((row) => parseJson<TeamMemoryEntry>(row.data_json));
    return [...groupRows, ...roleRows];
  }

  upsertApproval(approval: TeamApproval): TeamApproval {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO team_approvals (room_id, approval_id, created_at, data_json) VALUES (?, ?, ?, ?)",
      )
      .run(approval.roomId, approval.approvalId, approval.createdAt, JSON.stringify(approval));
    return approval;
  }

  listApprovals(roomId: string): TeamApproval[] {
    return this.db
      .prepare("SELECT data_json FROM team_approvals WHERE room_id = ? ORDER BY created_at DESC")
      .all(roomId)
      .map((row) => parseJson<TeamApproval>(row.data_json));
  }

  getRoomSnapshot(roomId: string, afterSeq?: number): TeamRoomSnapshot | null {
    const room = this.getRoom(roomId);
    if (!room) return null;
    const members = this.listMembers(roomId);
    const fromSeq = afterSeq ?? 0;
    const messages = this.listMessages(roomId, fromSeq);
    const latestSeqRow = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM team_messages WHERE room_id = ?")
      .get(roomId);
    const latestSeq = Number(latestSeqRow?.max_seq ?? 0);
    const { goal, pastGoals } = this.getGoalState(roomId);
    const roleNames = [...new Set(members.map((m) => m.roleName))];
    return {
      room,
      members,
      messages,
      calls: this.listCalls(roomId),
      goal,
      pastGoals,
      tasks: this.listTasks(roomId),
      approvals: this.listApprovals(roomId),
      memories: this.listMemories(roomId, roleNames),
      latestSeq,
      fromSeq,
      isIncremental: Boolean(afterSeq && afterSeq > 0),
      revision: room.revision,
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sessions.releaseAll();
    } finally {
      this.db.close();
    }
  }
}
