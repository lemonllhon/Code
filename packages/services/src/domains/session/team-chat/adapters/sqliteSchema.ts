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

export const TEAM_CHAT_SCHEMA_SQL = `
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
`;
