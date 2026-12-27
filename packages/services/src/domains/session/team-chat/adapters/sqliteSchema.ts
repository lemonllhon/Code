export interface SqliteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export function teamWrite<T>(db: SqliteDatabase, write: () => T): T {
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

// 每个窗口可能持有不同连接。不能只检查应用层的删除状态后再执行写入。
const insertGuards = ["members", "messages", "calls", "goals", "tasks", "approvals"]
  .map(
    (table) => `
CREATE TRIGGER IF NOT EXISTS team_${table}_room_guard
BEFORE INSERT ON team_${table}
WHEN NOT EXISTS (
  SELECT 1 FROM team_rooms WHERE room_id = NEW.room_id
  AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0
)
BEGIN SELECT RAISE(ABORT, 'Team room missing or deletion pending'); END;`,
  )
  .join("\n");

const schemaV1 = `
CREATE TABLE IF NOT EXISTS team_rooms (
  room_id TEXT PRIMARY KEY,
  workspace_key TEXT,
  archived_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_rooms_workspace ON team_rooms(workspace_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS team_members (
  room_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  data_json TEXT NOT NULL,
  PRIMARY KEY (room_id, member_id)
);

CREATE TABLE IF NOT EXISTS team_room_sessions (
  room_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  part_index INTEGER NOT NULL,
  project_json TEXT NOT NULL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1)),
  PRIMARY KEY (room_id, workspace_key, session_id)
);
CREATE INDEX IF NOT EXISTS idx_team_session_owners
ON team_room_sessions(session_id, workspace_key, room_id);

CREATE TABLE IF NOT EXISTS team_room_deletion_claims (
  room_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_pid INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS team_room_turns (
  room_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  owner_pid INTEGER NOT NULL,
  PRIMARY KEY (room_id, turn_id)
);

CREATE TABLE IF NOT EXISTS team_messages (
  room_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  message_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (room_id, seq)
);

CREATE TABLE IF NOT EXISTS team_calls (
  room_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (room_id, call_id)
);

CREATE TABLE IF NOT EXISTS team_goals (
  room_id TEXT PRIMARY KEY,
  goal_json TEXT,
  past_goals_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS team_tasks (
  room_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (room_id, task_id)
);

CREATE TABLE IF NOT EXISTS team_memories (
  memory_id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  data_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_team_memories_scope ON team_memories(scope, scope_key, updated_at DESC);

CREATE TABLE IF NOT EXISTS team_approvals (
  room_id TEXT NOT NULL,
  approval_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  PRIMARY KEY (room_id, approval_id)
);

${insertGuards}
CREATE TRIGGER IF NOT EXISTS team_group_memories_room_guard
BEFORE INSERT ON team_memories
WHEN NEW.scope = 'group' AND NOT EXISTS (
  SELECT 1 FROM team_rooms WHERE room_id = NEW.scope_key
  AND COALESCE(json_extract(data_json, '$.deletionPending'), 0) = 0
)
BEGIN SELECT RAISE(ABORT, 'Team room missing or deletion pending'); END;
`;

// 数组下标是迁移前版本；已发布的步骤不能改写，只能追加。
const migrations = [schemaV1] as const;

/** 仅在打开连接的 BEGIN IMMEDIATE 事务内调用，避免多个窗口基于同一旧版本升级。 */
export function migrateTeamSchema(db: SqliteDatabase): void {
  const version = db.prepare("PRAGMA user_version").get()?.user_version;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 0 ||
    version > migrations.length
  ) {
    throw new Error(`Unsupported team chat schema version: ${version}`);
  }
  for (let index = version; index < migrations.length; index++) {
    db.exec(migrations[index]!);
    db.exec(`PRAGMA user_version = ${index + 1}`);
  }
}
