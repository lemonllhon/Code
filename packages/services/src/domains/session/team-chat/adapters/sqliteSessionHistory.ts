import { randomUUID } from "node:crypto";
import { resolveWorkspaceKey, type TeamMember, type TeamRoom } from "@lcode/shared";
import { registerHiddenInternalSessionId } from "#src/domains/session/agent-host/hiddenInternalSessions.js";
import { getConversationWorkspaceDir } from "#src/foundation/paths.js";
import type { TeamSessionRecord } from "../app/ports.js";
import { teamWrite, type SqliteDatabase } from "./sqliteSchema.js";
import { recoverDetachedTeamTurns } from "./sqliteTurnRecovery.js";

function scopeKey(project: TeamRoom["project"]): string {
  return project ? resolveWorkspaceKey(project) : getConversationWorkspaceDir();
}

function freeProject(workspacePath: string): NonNullable<TeamRoom["project"]> {
  return { workspacePath, workspaceKey: workspacePath, isolation: "shared" };
}

/** 成员当前绑定可变，历史归属只追加。以下写事务均不跨 Host/CLI 调用。 */
export class TeamSessionHistory {
  private readonly ownerId = randomUUID();
  private retired = false;

  constructor(private readonly db: SqliteDatabase) {}

  /** 每次打开都在写事务内核验：旧写入者可能在迁移完成后才登记绑定。 */
  reconcileOnOpen(): void {
    // 旧库只有当前绑定可证实。换段中断时不可把已经登记过的旧会话回填到新项目。
    const rows = this.db
      .prepare(`
        SELECT r.data_json AS room, m.data_json AS member
        FROM team_rooms r JOIN team_members m ON m.room_id = r.room_id
        WHERE json_extract(m.data_json, '$.boundSessionId') IS NOT NULL
          AND COALESCE(json_extract(r.data_json, '$.deletionPending'), 0) = 0
          AND NOT EXISTS (
            SELECT 1 FROM team_room_sessions s WHERE s.room_id = r.room_id
            AND s.session_id = json_extract(m.data_json, '$.boundSessionId')
            AND s.member_id = m.member_id
          )
      `)
      .all();
    for (const row of rows) {
      this.bind(JSON.parse(String(row.room)), JSON.parse(String(row.member)));
    }
    // 与绑定回填、另一窗口的执行准入和删除认领互斥，不能先查无主再异步写入。
    recoverDetachedTeamTurns(this.db, this);
  }

  registerHiddenSessions(): void {
    for (const row of this.db.prepare("SELECT DISTINCT session_id FROM team_room_sessions").all()) {
      registerHiddenInternalSessionId(String(row.session_id));
    }
  }

  private isOwnerLive(pid: number): boolean {
    // 同一进程内也可能有多个窗口。只有能证明原进程退出才允许接管，权限不足或 PID 复用时保守拒绝。
    if (pid !== process.pid && Number.isSafeInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
      }
    }
    return true;
  }

  private claimOwner(roomId: string): string | undefined {
    const row = this.db
      .prepare("SELECT owner_id, owner_pid FROM team_room_deletion_claims WHERE room_id = ?")
      .get(roomId);
    return row && this.isOwnerLive(Number(row.owner_pid)) ? String(row.owner_id) : undefined;
  }

  tryEnter(roomId: string, memberId: string): (() => void) | undefined {
    if (this.retired) return undefined;
    // 派发准入与删除认领争用同一写事务，防止另一窗口观察到空闲后本窗口又提交执行。
    return teamWrite(this.db, () => {
      if (this.isClaimed(roomId)) return undefined;
      const turnId = randomUUID();
      const inserted = this.db
        .prepare(`
        INSERT INTO team_room_turns(room_id,member_id,turn_id,owner_id,owner_pid)
        SELECT room_id, ?, ?, ?, ? FROM team_rooms
        WHERE room_id = ? AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0
      `)
        .run(memberId, turnId, this.ownerId, process.pid, roomId);
      if (!inserted.changes) return undefined;
      return () => {
        // 关闭窗口时 releaseAll 已释放本窗口的租约，迟到的 finally 不能再访问已关闭的库。
        if (this.retired) return;
        // 同一成员的汇总和嵌套委派可能重叠，释放时只能移除本次回合。
        this.db
          .prepare("DELETE FROM team_room_turns WHERE room_id = ? AND turn_id = ? AND owner_id = ?")
          .run(roomId, turnId, this.ownerId);
      };
    });
  }

  private turnOwners(roomId: string, memberId?: string) {
    return this.db
      .prepare(
        "SELECT DISTINCT owner_id, owner_pid FROM team_room_turns WHERE room_id = ? AND (? IS NULL OR member_id = ?)",
      )
      .all(roomId, memberId ?? null, memberId ?? null);
  }

  isTurnActive(roomId: string, memberId?: string): boolean {
    return this.turnOwners(roomId, memberId).some((row) => this.isOwnerLive(Number(row.owner_pid)));
  }

  private assertTurnsDrained(roomId: string, allowOwn: boolean): void {
    for (const row of this.turnOwners(roomId)) {
      if (allowOwn && row.owner_id === this.ownerId) continue;
      if (this.isOwnerLive(Number(row.owner_pid))) throw new Error("TEAM_DELETE_BUSY");
      this.db
        .prepare("DELETE FROM team_room_turns WHERE room_id = ? AND owner_id = ?")
        .run(roomId, row.owner_id);
    }
  }

  isClaimed(roomId: string): boolean {
    return this.claimOwner(roomId) !== undefined;
  }

  claim(roomId: string): void {
    teamWrite(this.db, () => {
      if (!this.db.prepare("SELECT 1 FROM team_rooms WHERE room_id = ?").get(roomId)) {
        throw new Error("TEAM_DELETE_CHANGED");
      }
      if (this.isClaimed(roomId)) throw new Error("TEAM_DELETE_BUSY");
      this.assertTurnsDrained(roomId, true);
      this.db
        .prepare(
          "INSERT OR REPLACE INTO team_room_deletion_claims(room_id,owner_id,owner_pid) VALUES (?, ?, ?)",
        )
        .run(roomId, this.ownerId, process.pid);
    });
  }

  release(roomId: string): void {
    this.db
      .prepare("DELETE FROM team_room_deletion_claims WHERE owner_id = ? AND room_id = ?")
      .run(this.ownerId, roomId);
  }

  releaseAll(): void {
    if (this.retired) return;
    this.retired = true;
    teamWrite(this.db, () => {
      this.db.prepare("DELETE FROM team_room_turns WHERE owner_id = ?").run(this.ownerId);
      this.db.prepare("DELETE FROM team_room_deletion_claims WHERE owner_id = ?").run(this.ownerId);
    });
  }

  private assertNoOtherOwner(roomId: string): void {
    const owner = this.claimOwner(roomId);
    if (owner !== undefined && owner !== this.ownerId) throw new Error("TEAM_DELETE_BUSY");
  }

  has(sessionId: string): boolean {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM team_room_sessions WHERE session_id = ? LIMIT 1")
        .get(sessionId),
    );
  }

  /** 仅从成员写入事务内调用。首次登记时保存原项目快照，不能用后来的项目替换它。 */
  bind(room: TeamRoom, member: TeamMember): void {
    const sessionId = member.boundSessionId;
    if (!sessionId) return;
    const key = scopeKey(room.project);
    // 自由群数据目录可迁移。同一段的既有绑定沿用首次执行路径，不能被新目录重复登记。
    if (
      !room.project &&
      this.db
        .prepare(`
      SELECT 1 FROM team_room_sessions WHERE room_id = ? AND part_index = ? AND session_id = ?
    `)
        .get(room.roomId, room.partIndex, sessionId)
    )
      return;
    const conflict = this.db
      .prepare(`
      SELECT 1 FROM team_room_sessions s JOIN team_rooms r ON r.room_id = s.room_id
      WHERE s.session_id = ? AND s.workspace_key = ? AND s.room_id <> ?
        AND json_extract(r.data_json, '$.deletionPending') = 1
    `)
      .get(sessionId, key, room.roomId);
    if (conflict) throw new Error("TEAM_DELETE_CONFLICT");
    this.db
      .prepare(`
      INSERT INTO team_room_sessions(room_id, workspace_key, session_id, member_id, part_index, project_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(room_id, workspace_key, session_id) DO NOTHING
    `)
      .run(
        room.roomId,
        key,
        sessionId,
        member.memberId,
        room.partIndex,
        JSON.stringify(room.project ?? freeProject(key)),
      );
  }

  list(roomId: string): TeamSessionRecord[] {
    return this.db
      .prepare(`
      SELECT workspace_key, session_id, member_id, part_index, project_json, completed
      FROM team_room_sessions WHERE room_id = ? ORDER BY part_index, workspace_key, session_id
    `)
      .all(roomId)
      .map((row) => {
        // 旧自由群的项目字段为 null，真正的原路径仍保存在此行的工作区身份键中。
        const project: TeamRoom["project"] =
          JSON.parse(String(row.project_json)) ?? freeProject(String(row.workspace_key));
        if (scopeKey(project) !== row.workspace_key) {
          throw new Error("TEAM_DELETE_CONFLICT");
        }
        return {
          roomId,
          project,
          sessionId: String(row.session_id),
          memberId: String(row.member_id),
          partIndex: Number(row.part_index),
          completed: row.completed === 1,
        };
      });
  }

  assertOwnership(roomId: string): void {
    const otherOwner = this.db
      .prepare(`
        SELECT 1 FROM team_room_sessions s JOIN team_room_sessions other
          ON s.session_id = other.session_id AND s.workspace_key = other.workspace_key
        WHERE s.room_id = ? AND s.room_id <> other.room_id LIMIT 1
      `)
      .get(roomId);
    if (otherOwner) throw new Error("TEAM_DELETE_CONFLICT");
  }

  begin(roomId: string, validate: (room: TeamRoom, sessions: TeamSessionRecord[]) => void): void {
    teamWrite(this.db, () => {
      this.assertNoOtherOwner(roomId);
      this.assertTurnsDrained(roomId, false);
      const row = this.db.prepare("SELECT data_json FROM team_rooms WHERE room_id = ?").get(roomId);
      if (!row) throw new Error("Team room not found");
      // 预览与确认之间其他窗口可能登记新绑定，冻结写事务内必须重新核实所有权。
      this.assertOwnership(roomId);
      validate(JSON.parse(String(row.data_json)), this.list(roomId));
      this.db
        .prepare(`
        UPDATE team_rooms SET revision = revision+1,
          data_json = json_set(data_json, '$.deletionPending', json('true'), '$.revision', revision+1)
        WHERE room_id = ?
      `)
        .run(roomId);
    });
  }

  markCompleted(record: TeamSessionRecord): void {
    const result = this.db
      .prepare(`
      UPDATE team_room_sessions SET completed = 1
      WHERE room_id = ? AND workspace_key = ? AND session_id = ? AND member_id = ? AND part_index = ?
        AND NOT EXISTS (SELECT 1 FROM team_room_deletion_claims WHERE room_id = team_room_sessions.room_id
          AND owner_id <> ?)
        AND EXISTS (SELECT 1 FROM team_rooms WHERE room_id = team_room_sessions.room_id
          AND json_extract(data_json, '$.deletionPending') = 1)
    `)
      .run(
        record.roomId,
        scopeKey(record.project),
        record.sessionId,
        record.memberId,
        record.partIndex,
        this.ownerId,
      );
    if (!result.changes) throw new Error("Team session is not part of the frozen deletion");
  }

  finish(roomId: string): boolean {
    return teamWrite(this.db, () => {
      this.assertNoOtherOwner(roomId);
      const row = this.db.prepare("SELECT data_json FROM team_rooms WHERE room_id = ?").get(roomId);
      if (!row) return false;
      const room: TeamRoom = JSON.parse(String(row.data_json));
      if (!room.deletionPending || this.list(roomId).some((s) => !s.completed)) {
        throw new Error("Team session cleanup is incomplete");
      }
      // 删除群级记忆，角色记忆按角色跨群共享，不能按 sourceRoomId 一并删除。
      for (const table of [
        "rooms",
        "members",
        "messages",
        "calls",
        "goals",
        "tasks",
        "approvals",
        "room_sessions",
        "room_turns",
        "room_deletion_claims",
      ]) {
        this.db.prepare(`DELETE FROM team_${table} WHERE room_id = ?`).run(roomId);
      }
      this.db
        .prepare("DELETE FROM team_memories WHERE scope = 'group' AND scope_key = ?")
        .run(roomId);
      return true;
    });
  }
}
