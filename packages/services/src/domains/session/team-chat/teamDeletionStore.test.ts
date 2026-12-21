import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import {
  buildRemoteWorkspaceIdentity,
  teamMemberSchema,
  teamRoomSchema,
  type TeamMessage,
  type TeamRoom,
} from "@lcode/shared";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";

const project = {
  workspaceKey: "label",
  workspacePath: "/workspace",
  isolation: "shared",
} as const;
function room(roomId: string, binding: TeamRoom["project"] = project) {
  return teamRoomSchema.parse({
    roomId,
    name: "交付组",
    project: binding,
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
function invite(roomId: string): Omit<TeamMessage, "seq"> {
  return {
    roomId,
    messageId: "m1",
    partIndex: 1,
    envelope: "invite",
    senderType: "user",
    senderName: "User",
    text: "example",
    mentions: [],
    attachments: [],
    createdAt: 1,
  };
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "team-deletion-"));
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

test("cleanup ownership is exclusive across windows and releases independently of frozen progress", async (t) => {
  const { open } = await fixture(t);
  const first = open();
  const other = open();
  first.createRoom(room("one"), [member("chief", "busy")]);
  first.createRoom(room("two"), []);
  assert.equal(first.isRoomDeletionClaimed("one"), false);
  first.claimRoomDeletion("one");
  assert.equal(first.isRoomDeletionClaimed("one"), true);
  assert.equal(other.isRoomDeletionClaimed("one"), true);
  other.releaseRoomDeletion("one");
  assert.throws(() => other.claimRoomDeletion("one"), /TEAM_DELETE_BUSY/);
  assert.throws(() => first.claimRoomDeletion("one"), /TEAM_DELETE_BUSY/);
  other.claimRoomDeletion("two");
  assert.equal(other.isRoomDeletionClaimed("two"), true);
  first.releaseRoomDeletion("one");
  first.releaseRoomDeletion("one");
  assert.equal(other.isRoomDeletionClaimed("one"), false);
  first.claimRoomDeletion("one");
  first.beginRoomDeletion("one", () => {});
  first.close();
  assert.equal(other.isRoomDeletionClaimed("one"), false);
  assert.equal(other.isRoomDeletionClaimed("two"), true);
  assert.equal(other.getRoom("one")?.deletionPending, true);
  other.claimRoomDeletion("one");
  first.releaseRoomDeletion("one");
  assert.equal(other.isRoomDeletionClaimed("one"), true);
  other.markRoomSessionDeleted(other.listRoomSessions("one")[0]!);
  other.deleteRoom("one");
  assert.equal(other.isRoomDeletionClaimed("one"), false);
  other.releaseRoomDeletion("one");
  assert.throws(() => other.claimRoomDeletion("one"), /TEAM_DELETE_CHANGED/);
});

test("another window cannot delete an active room; nested turns drain individually", async (t) => {
  const { open } = await fixture(t);
  const first = open();
  const other = open();
  assert.equal(first.tryEnterRoomTurn("missing", "chief"), undefined);
  first.createRoom(room("one"), [member("chief")]);
  const a = first.tryEnterRoomTurn("one", "chief");
  const b = first.tryEnterRoomTurn("one", "chief");
  assert.ok(a && b);
  assert.equal(other.isRoomTurnActive("one", "tester"), false);
  a();
  a();
  assert.equal(other.isRoomTurnActive("one", "chief"), true);
  assert.throws(() => other.claimRoomDeletion("one"), /TEAM_DELETE_BUSY/);
  first.claimRoomDeletion("one");
  assert.equal(other.tryEnterRoomTurn("one", "chief"), undefined);
  assert.equal(first.tryEnterRoomTurn("one", "chief"), undefined);
  assert.throws(() => first.beginRoomDeletion("one", () => {}), /TEAM_DELETE_BUSY/);
  b();
  assert.equal(other.isRoomTurnActive("one"), false);
  first.releaseRoomDeletion("one");
  const c = other.tryEnterRoomTurn("one", "chief");
  assert.ok(c);
  other.close();
  c();
  first.claimRoomDeletion("one");
  first.beginRoomDeletion("one", () => {});
  first.releaseRoomDeletion("one");
  assert.equal(first.tryEnterRoomTurn("one", "chief"), undefined);
});

test("a dead owner process can be replaced without waiting or losing its partial progress", async (t) => {
  const { open, path } = await fixture(t);
  const db = open();
  db.createRoom(room("one"), [member("a", "one"), member("b", "two")]);
  db.createRoom(room("two"), [member("chief")]);
  const source = `
    import { TeamChatSqliteStore } from ${JSON.stringify(new URL("./adapters/sqliteStore.ts", import.meta.url).href)};
    const db = new TeamChatSqliteStore(process.argv[1]);
    db.claimRoomDeletion("one");
    db.beginRoomDeletion("one",()=>{});
    db.markRoomSessionDeleted(db.listRoomSessions("one")[0]);
    if (!db.tryEnterRoomTurn("two","chief")) throw new Error("No entry");
    process.exit(0);
  `;
  await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", source, path],
    { windowsHide: true },
  );
  assert.equal(db.isRoomDeletionClaimed("one"), false);
  assert.equal(db.isRoomTurnActive("two"), false);
  db.claimRoomDeletion("two");
  db.beginRoomDeletion("two", () => {});
  assert.ok(db.deleteRoom("two"));
  db.claimRoomDeletion("one");
  assert.equal(db.isRoomDeletionClaimed("one"), true);
  db.beginRoomDeletion("one", (current, records) => {
    assert.equal(current.deletionPending, true);
    assert.deepEqual(
      records.map((record) => record.completed),
      [true, false],
    );
  });
});

test("old team databases migrate only provable bindings and retain deleted members and prior projects", async (t) => {
  const { path, open } = await fixture(t);
  const old = new DatabaseSync(path);
  try {
    old.exec(`
      CREATE TABLE team_rooms (room_id TEXT PRIMARY KEY, workspace_key TEXT, archived_at INTEGER, revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, data_json TEXT NOT NULL);
      CREATE TABLE team_members (room_id TEXT NOT NULL, member_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL, PRIMARY KEY(room_id, member_id));
    `);
    old
      .prepare("INSERT INTO team_rooms VALUES ('a', NULL, NULL, 0, 1, ?)")
      .run(JSON.stringify(room("a")));
    old
      .prepare("INSERT INTO team_members VALUES ('a', 'chief', 1, ?)")
      .run(JSON.stringify(member("chief", "original")));
    old
      .prepare("INSERT INTO team_members VALUES ('a', 'never', 2, ?)")
      .run(JSON.stringify(member("never")));
  } finally {
    old.close();
  }

  const first = open();
  assert.deepEqual(first.listRoomSessions("a"), [
    {
      roomId: "a",
      memberId: "chief",
      partIndex: 1,
      project,
      sessionId: "original",
      completed: false,
    },
  ]);
  first.upsertMember("a", member("chief", "original"));
  first.upsertMember("a", member("chief", "replacement"));
  first.deleteMember("a", "chief");
  const workspaceIdentity = buildRemoteWorkspaceIdentity("/workspace", {
    kind: "wsl",
    distro: "fixture",
  });
  const remote = {
    ...project,
    workspaceIdentity,
    remoteSessionId: "r",
    isolation: "worktree" as const,
  };
  first.updateRoom({ ...room("a", remote), partIndex: 2 });
  first.upsertMember("a", member("next", "original"));
  first.upsertMember("a", member("next", "original"));
  first.upsertMember("a", member("next"));
  first.close();

  const reopened = open();
  const history = reopened.listRoomSessions("a");
  assert.equal(history.length, 3);
  const next = history.find((r) => r.partIndex === 2);
  assert.deepEqual(next?.project, remote);
  assert.equal(next?.memberId, "next");
  assert.equal(next?.sessionId, "original");
  assert.ok(reopened.hasBoundSessionId("replacement"));
  assert.ok(reopened.listMembers("a").every((m) => !m.boundSessionId));
});

test("the confirmed room freezes across connections, persists partial progress and deletes only group-owned rows", async (t) => {
  const { open } = await fixture(t);
  const first = open();
  first.createRoom(room("a"), [member("chief", "sid1"), member("tester", "sid2")]);
  first.createRoom(room("b"), [member("chief", "different")]);
  assert.ok(first.hasBoundSessionId("sid1"));
  const second = open();
  first.appendMessage("a", invite("a"));
  first.upsertGoal("a", null, []);
  for (const scope of ["role", "group"] as const) {
    first.upsertMemory({
      memoryId: scope,
      scope,
      scopeKey: scope === "group" ? "a" : "chief",
      sourceRoomId: "a",
      title: "memo",
      content: "body",
      createdAt: 1,
      updatedAt: 1,
    });
  }
  const sessions = first.listRoomSessions("a");
  assert.throws(() => first.deleteRoom("a"));
  assert.throws(() => first.markRoomSessionDeleted(sessions[0]!));
  assert.throws(
    () =>
      first.beginRoomDeletion("a", () => {
        throw new Error("stale");
      }),
    /stale/,
  );
  assert.ok(!first.getRoom("a")?.deletionPending);
  first.beginRoomDeletion("a", (actual, records) => {
    assert.equal(actual.roomId, "a");
    assert.deepEqual(records, sessions);
  });
  assert.equal(second.getRoom("a")?.deletionPending, true);
  assert.throws(() => second.createRoom(room("a"), [member("late", "sid3")]));
  assert.throws(
    () => second.createRoom(room("new"), [member("late", "sid1")]),
    /TEAM_DELETE_CONFLICT/,
  );
  assert.equal(second.getRoom("new"), null);
  assert.throws(() => second.upsertMember("a", member("chief", "sid3")));
  assert.throws(() => second.upsertMember("a", member("late", "sid3")));
  assert.throws(() => second.updateRoom(room("a")));
  assert.throws(() => second.appendMessage("a", invite("a")));
  assert.throws(() => second.upsertGoal("a", null, []));
  assert.throws(() => second.upsertMember("b", member("late", "sid2")));
  second.deleteMember("a", "chief");
  assert.equal(second.deleteMemory("group"), false);
  assert.equal(second.listMembers("a").length, 2);
  assert.deepEqual(second.listRoomSessions("a"), sessions);
  assert.equal(second.listMembers("b").length, 1);
  assert.throws(() => first.markRoomSessionDeleted({ ...sessions[0]!, memberId: "fake" }));
  first.markRoomSessionDeleted(sessions[0]!);
  first.markRoomSessionDeleted(sessions[0]!);
  assert.throws(() => first.deleteRoom("a"));
  assert.equal(first.listMessages("a").length, 1);
  first.close();
  second.close();

  const retry = open();
  retry.beginRoomDeletion("a", (actual, records) => {
    assert.equal(actual.deletionPending, true);
    assert.deepEqual(
      records.filter((r) => r.completed).map((r) => r.sessionId),
      [sessions[0]!.sessionId],
    );
  });
  retry.markRoomSessionDeleted(sessions[1]!);
  assert.ok(retry.deleteRoom("a"));
  assert.equal(retry.deleteRoom("a"), false);
  assert.equal(retry.getRoomSnapshot("a"), null);
  assert.equal(retry.listMembers("a").length, 0);
  assert.equal(retry.listMessages("a").length, 0);
  assert.equal(retry.listRoomSessions("a").length, 0);
  assert.equal(retry.listMemories("a").length, 0);
  assert.equal(retry.listMemories("b", ["chief"]).length, 1);
  assert.equal(retry.listRoomSessions("b").length, 1);
  assert.throws(() => retry.upsertMember("a", member("late", "sid3")));
  assert.throws(() => retry.appendMessage("a", invite("a")));
});

test("shared task ownership blocks deletion, same paths in distinct remote workspaces are independent", async (t) => {
  const { open } = await fixture(t);
  const db = open();
  db.createRoom(room("a"), [member("chief", "shared")]);
  db.createRoom(room("b", { ...project, workspaceKey: "other-label" }), [
    member("backend", "shared"),
  ]);
  db.deleteMember("b", "backend");
  assert.throws(() => db.assertRoomSessionOwnership("a"), /TEAM_DELETE_CONFLICT/);
  assert.throws(() => db.beginRoomDeletion("a", () => {}), /TEAM_DELETE_CONFLICT/);
  assert.ok(!db.getRoom("a")?.deletionPending);
  const remote = {
    ...project,
    workspaceIdentity: buildRemoteWorkspaceIdentity(project.workspacePath, { kind: "wsl" }),
    remoteSessionId: "r",
  };
  db.createRoom(room("remote", remote), [member("chief", "shared")]);
  db.beginRoomDeletion("remote", () => {});
  db.markRoomSessionDeleted(db.listRoomSessions("remote")[0]!);
  assert.ok(db.deleteRoom("remote"));
  db.createRoom(room("empty", null), []);
  db.beginRoomDeletion("empty", () => {});
  assert.ok(db.deleteRoom("empty"));
});

test("room and binding writes roll back together when recording a session fails", async (t) => {
  const { open, path } = await fixture(t);
  const db = open();
  db.createRoom(room("a"), [member("chief")]);
  const other = new DatabaseSync(path);
  try {
    other.exec(
      "CREATE TRIGGER reject_binding BEFORE INSERT ON team_room_sessions BEGIN SELECT RAISE(ABORT,'binding failure'); END",
    );
  } finally {
    other.close();
  }
  assert.throws(() => db.upsertMember("a", member("chief", "no")), /binding failure/);
  assert.equal(db.listMembers("a")[0]?.boundSessionId, undefined);
  assert.throws(() => db.createRoom(room("b"), [member("chief", "no")]), /binding failure/);
  assert.equal(db.getRoom("b"), null);
  assert.equal(db.hasBoundSessionId("no"), false);
});

test("failed final transaction keeps the completed ledger and timeline until a retry succeeds", async (t) => {
  const { open, path } = await fixture(t);
  const db = open();
  db.createRoom(room("free", null), [member("chief", "same"), member("tester", "same")]);
  db.appendMessage("free", invite("free"));
  const other = new DatabaseSync(path);
  try {
    assert.equal(db.listRoomSessions("free")[0]?.project?.isolation, "shared");
    // 模拟旧版自由群资料目录迁移，当前默认目录已不是最初绑定的执行目录。
    other.exec("UPDATE team_room_sessions SET workspace_key='/old/default', project_json='null'");
    db.upsertMember("free", member("chief", "same"));
    db.beginRoomDeletion("free", (saved, records) => {
      assert.equal(records.length, 1);
      assert.equal(saved.project, null);
      assert.equal(records[0]?.project?.workspacePath, "/old/default");
    });
    db.markRoomSessionDeleted(db.listRoomSessions("free")[0]!);
    other.exec(
      "CREATE TRIGGER reject_finish BEFORE DELETE ON team_room_sessions BEGIN SELECT RAISE(ABORT,'finish failure'); END",
    );
    assert.throws(() => db.deleteRoom("free"), /finish failure/);
    assert.equal(db.getRoom("free")?.deletionPending, true);
    assert.equal(db.listMembers("free").length, 2);
    assert.equal(db.listMessages("free").length, 1);
    assert.equal(db.listRoomSessions("free")[0]?.completed, true);
    other.exec("DROP TRIGGER reject_finish");
    assert.ok(db.deleteRoom("free"));
  } finally {
    other.close();
  }
});
