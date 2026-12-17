/* 自建远控网关房间与身份持久化存储（基于 Node 24 内置 node:sqlite DatabaseSync，WAL 模式零原生编译依赖）。 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { constantTimeEqual, sha256Base64url } from "./relayCrypto.js";
import {
  DATA_GRACE_MS,
  HOST_GRACE_MS,
  HOST_TOKEN_PATTERN,
  UNCREATED_HOST_AUTH_TTL_MS,
  type RelayStoredRoomRecord,
} from "./relayTypes.js";

interface RelayRoomRow {
  room_id: string;
  host_auth_hash: string | null;
  persistent_host_auth: number;
  host_gen: number;
  data_gen: number;
  uncreated_deadline_at: number | null;
  room_json: string | null;
}

function mapBootRow(row: Record<string, SQLOutputValue>): {
  room_id: string;
  room_json: string | null;
  uncreated_deadline_at: number | null;
} {
  return {
    room_id: String(row.room_id ?? ""),
    room_json: typeof row.room_json === "string" ? row.room_json : null,
    uncreated_deadline_at:
      typeof row.uncreated_deadline_at === "number" ? row.uncreated_deadline_at : null,
  };
}

function mapRoomRow(row: Record<string, SQLOutputValue>): RelayRoomRow {
  return {
    room_id: String(row.room_id ?? ""),
    host_auth_hash: typeof row.host_auth_hash === "string" ? row.host_auth_hash : null,
    persistent_host_auth: Number(row.persistent_host_auth ?? 0),
    host_gen: Number(row.host_gen ?? 0),
    data_gen: Number(row.data_gen ?? 0),
    uncreated_deadline_at:
      typeof row.uncreated_deadline_at === "number" ? row.uncreated_deadline_at : null,
    room_json: typeof row.room_json === "string" ? row.room_json : null,
  };
}

export class RelaySqliteStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS relay_rooms (
        room_id TEXT PRIMARY KEY,
        host_auth_hash TEXT,
        persistent_host_auth INTEGER NOT NULL DEFAULT 0,
        host_gen INTEGER NOT NULL DEFAULT 0,
        data_gen INTEGER NOT NULL DEFAULT 0,
        uncreated_deadline_at INTEGER,
        room_json TEXT,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  /**
   * 进程热重启/容器重启恢复协调：
   * 旧进程的活跃内存 WebSocket 已随重启释放，因此把所有仍存活的 room 记录转入 30s Host 重连宽限与 60s 客户端宽限，
   * 保证手机若早于桌面 1s 重连会收到标准 1013 重试，桌面重连后无缝恢复原房间与全部已授权桥接。
   */
  reconcileLiveRoomsOnBoot(now = Date.now()): string[] {
    const rows = this.db
      .prepare("SELECT room_id, room_json, uncreated_deadline_at FROM relay_rooms")
      .all()
      .map(mapBootRow);
    const activeRoomIds: string[] = [];
    for (const row of rows) {
      if (!row.room_json) {
        if (row.uncreated_deadline_at !== null) {
          activeRoomIds.push(row.room_id);
        }
        continue;
      }
      try {
        const record = JSON.parse(row.room_json) as RelayStoredRoomRecord;
        if (record.mode === "multi") {
          record.hostLastSeen = null;
          record.hostGraceUntil = record.hostGraceUntil ?? now + HOST_GRACE_MS;
          record.pendingRequests = [];
          for (const bridge of record.bridges) {
            bridge.lastSeen = null;
            bridge.graceUntil = bridge.graceUntil ?? now + DATA_GRACE_MS;
          }
        } else {
          record.hostLastSeen = null;
          record.dataLastSeen = null;
          record.hostGraceUntil = record.hostGraceUntil ?? now + HOST_GRACE_MS;
          record.pending = null;
          if (record.bridge) {
            record.dataGraceUntil = record.dataGraceUntil ?? now + DATA_GRACE_MS;
          }
        }
        this.db
          .prepare("UPDATE relay_rooms SET room_json = ?, updated_at = ? WHERE room_id = ?")
          .run(JSON.stringify(record), now, row.room_id);
        activeRoomIds.push(row.room_id);
      } catch (parseErr) {
        // 损坏记录直接清除临时快照，保留可能的 persistentHostAuth 身份绑定。
        void parseErr;
        this.clearRoomSnapshot(row.room_id, now);
      }
    }
    return activeRoomIds;
  }

  private getRow(roomId: string): RelayRoomRow | undefined {
    const row = this.db
      .prepare(
        `SELECT room_id, host_auth_hash, persistent_host_auth, host_gen, data_gen, uncreated_deadline_at, room_json
         FROM relay_rooms WHERE room_id = ?`,
      )
      .get(roomId);
    return row ? mapRoomRow(row) : undefined;
  }

  verifyOrBindHostToken(roomId: string, rawToken: string | undefined, now = Date.now()): boolean {
    const token = (rawToken ?? "").trim();
    if (!HOST_TOKEN_PATTERN.test(token)) return false;
    const presentedHash = sha256Base64url(token);
    const existing = this.getRow(roomId);
    if (existing?.host_auth_hash) {
      return constantTimeEqual(presentedHash, existing.host_auth_hash);
    }
    const uncreatedDeadline = now + UNCREATED_HOST_AUTH_TTL_MS;
    if (existing) {
      this.db
        .prepare(
          "UPDATE relay_rooms SET host_auth_hash = ?, uncreated_deadline_at = ?, updated_at = ? WHERE room_id = ?",
        )
        .run(presentedHash, existing.room_json ? null : uncreatedDeadline, now, roomId);
    } else {
      this.db
        .prepare(
          `INSERT INTO relay_rooms (room_id, host_auth_hash, persistent_host_auth, host_gen, data_gen, uncreated_deadline_at, room_json, updated_at)
           VALUES (?, ?, 0, 0, 0, ?, NULL, ?)`,
        )
        .run(roomId, presentedHash, uncreatedDeadline, now);
    }
    return true;
  }

  nextHostGen(roomId: string, now = Date.now()): number {
    const existing = this.getRow(roomId);
    const next = (existing?.host_gen ?? 0) + 1;
    if (existing) {
      this.db
        .prepare("UPDATE relay_rooms SET host_gen = ?, updated_at = ? WHERE room_id = ?")
        .run(next, now, roomId);
    } else {
      this.db
        .prepare(
          `INSERT INTO relay_rooms (room_id, host_auth_hash, persistent_host_auth, host_gen, data_gen, uncreated_deadline_at, room_json, updated_at)
           VALUES (?, NULL, 0, ?, 0, NULL, NULL, ?)`,
        )
        .run(roomId, next, now);
    }
    return next;
  }

  getHostGen(roomId: string): number {
    return this.getRow(roomId)?.host_gen ?? 0;
  }

  nextDataGen(roomId: string, now = Date.now()): number {
    const existing = this.getRow(roomId);
    const next = (existing?.data_gen ?? 0) + 1;
    if (existing) {
      this.db
        .prepare("UPDATE relay_rooms SET data_gen = ?, updated_at = ? WHERE room_id = ?")
        .run(next, now, roomId);
    } else {
      this.db
        .prepare(
          `INSERT INTO relay_rooms (room_id, host_auth_hash, persistent_host_auth, host_gen, data_gen, uncreated_deadline_at, room_json, updated_at)
           VALUES (?, NULL, 0, 0, ?, NULL, NULL, ?)`,
        )
        .run(roomId, next, now);
    }
    return next;
  }

  isPersistentHostAuth(roomId: string): boolean {
    return (this.getRow(roomId)?.persistent_host_auth ?? 0) === 1;
  }

  getUncreatedDeadline(roomId: string): number | null {
    const row = this.getRow(roomId);
    if (!row || row.room_json !== null) return null;
    return row.uncreated_deadline_at;
  }

  loadRoom(roomId: string): RelayStoredRoomRecord | null {
    const row = this.getRow(roomId);
    if (!row?.room_json) return null;
    try {
      return JSON.parse(row.room_json) as RelayStoredRoomRecord;
    } catch (parseErr) {
      // 持久化记录异常损坏时按房间不存在处理，避免阻塞重注册。
      void parseErr;
      return null;
    }
  }

  saveRoom(room: RelayStoredRoomRecord, now = Date.now()): void {
    const existing = this.getRow(room.roomId);
    const promotePersistent =
      room.mode === "multi" && room.persistentRoom === true && room.devices.length > 0;
    const persistentFlag = promotePersistent || existing?.persistent_host_auth === 1 ? 1 : 0;
    const json = JSON.stringify(room);
    if (existing) {
      this.db
        .prepare(
          `UPDATE relay_rooms
           SET persistent_host_auth = ?, uncreated_deadline_at = NULL, room_json = ?, updated_at = ?
           WHERE room_id = ?`,
        )
        .run(persistentFlag, json, now, room.roomId);
    } else {
      this.db
        .prepare(
          `INSERT INTO relay_rooms (room_id, host_auth_hash, persistent_host_auth, host_gen, data_gen, uncreated_deadline_at, room_json, updated_at)
           VALUES (?, NULL, ?, ?, 0, NULL, ?, ?)`,
        )
        .run(room.roomId, persistentFlag, room.hostGen, json, now);
    }
  }

  clearRoomSnapshot(roomId: string, now = Date.now()): void {
    const existing = this.getRow(roomId);
    if (!existing) return;
    if (existing.persistent_host_auth === 1 && existing.host_auth_hash) {
      // 稳定房间停止或宽限耗尽后保留不可变 hostAuthHash 与单调 generation，防止离线期间被其他 token 抢占。
      this.db
        .prepare(
          "UPDATE relay_rooms SET room_json = NULL, uncreated_deadline_at = NULL, updated_at = ? WHERE room_id = ?",
        )
        .run(now, roomId);
      return;
    }
    // 非持久房间：若当前既无持久化身份也无需保留孤儿 hostAuthHash，清空快照与临时绑定，仅保留 generation 防重入碰撞。
    if (existing.host_gen > 0 || existing.data_gen > 0) {
      this.db
        .prepare(
          `UPDATE relay_rooms
           SET host_auth_hash = NULL, persistent_host_auth = 0, uncreated_deadline_at = NULL, room_json = NULL, updated_at = ?
           WHERE room_id = ?`,
        )
        .run(now, roomId);
    } else {
      this.db.prepare("DELETE FROM relay_rooms WHERE room_id = ?").run(roomId);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    } catch (checkpointErr) {
      // 内存库或只读关闭场景不支持 WAL checkpoint，继续关闭句柄即可。
      void checkpointErr;
    }
    this.db.close();
  }
}
