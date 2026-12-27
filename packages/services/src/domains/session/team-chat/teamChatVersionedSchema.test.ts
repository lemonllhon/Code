import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { teamMemberSchema, teamRoomSchema } from "@lcode/shared";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";

const project = {
  workspaceKey: "label",
  workspacePath: "/workspace",
  isolation: "shared",
} as const;
function room(roomId: string) {
  return teamRoomSchema.parse({
    roomId,
    name: "交付组",
    project,
    createdAt: 1,
    updatedAt: 1,
  });
}
function member(memberId: string, boundSessionId?: string) {
  return teamMemberSchema.parse({
    memberId,
    boundSessionId,
    displayName: memberId,
    roleName: memberId,
    updatedAt: 1,
  });
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "team-schema-"));
  const path = join(dir, "room.sqlite");
  const stores: TeamChatSqliteStore[] = [];
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    path,
    open() {
      const store = new TeamChatSqliteStore(path);
      stores.push(store);
      return store;
    },
  };
}

test("a failed v0 upgrade rolls back schema and version and can be retried", async (t) => {
  const { path, open } = await fixture(t);
  const raw = new DatabaseSync(path);
  try {
    raw.exec(`
      CREATE TABLE team_rooms (room_id TEXT PRIMARY KEY, workspace_key TEXT, archived_at INTEGER, revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, data_json TEXT NOT NULL);
      CREATE TABLE idx_team_session_owners (placeholder TEXT);
    `);
    raw
      .prepare("INSERT INTO team_rooms VALUES ('old', NULL, NULL, 0, 1, ?)")
      .run(JSON.stringify(room("old")));
    const schema = () => raw.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name").all();
    const before = schema();
    assert.throws(open, /idx_team_session_owners/);
    assert.deepEqual(schema(), before);
    assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 0);
    raw.exec("DROP TABLE idx_team_session_owners");
    assert.deepEqual(open().getRoom("old"), room("old"));
    assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 1);
  } finally {
    raw.close();
  }
});

test("an unsupported schema is rejected without installing v1 objects", async (t) => {
  const { path, open } = await fixture(t);
  const raw = new DatabaseSync(path);
  try {
    raw.exec("PRAGMA user_version = 42");
    assert.throws(open, /unsupported.*42/i);
    assert.equal(raw.prepare("PRAGMA user_version").get()?.user_version, 42);
    assert.deepEqual(raw.prepare("SELECT name FROM sqlite_schema").all(), []);
  } finally {
    raw.close();
  }
});

test("a current database skips DDL but still reconciles later legacy writes", async (t) => {
  const { path, open } = await fixture(t);
  const first = open();
  first.createRoom(room("old"), []);
  first.close();
  const legacy = new DatabaseSync(path);
  try {
    legacy
      .prepare("INSERT INTO team_members VALUES ('old', 'chief', 0, ?)")
      .run(JSON.stringify(member("chief", "new-binding")));
    const exec = t.mock.method(DatabaseSync.prototype, "exec");
    for (let i = 0; i < 2; i++) {
      const store = open();
      assert.deepEqual(
        store.listRoomSessions("old").map((s) => s.sessionId),
        ["new-binding"],
      );
      store.close();
    }
    assert.ok(
      !exec.mock.calls.some(({ arguments: [sql] }) => /\b(CREATE|ALTER|DROP)\s/i.test(sql)),
    );
    assert.equal(legacy.prepare("PRAGMA user_version").get()?.user_version, 1);
  } finally {
    legacy.close();
  }
});
