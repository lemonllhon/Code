import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import {
  resolveTeamCheckpoint,
  teamApprovalSchema,
  teamCallSchema,
  teamMemberSchema,
  teamRoomSchema,
  type TeamMember,
} from "@lcode/shared";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "team-orphan-"));
  const path = join(root, "team.sqlite");
  const stores: TeamChatSqliteStore[] = [];
  t.after(async () => {
    for (const store of stores) store.close();
    await rm(root, { recursive: true, force: true });
  });
  const open = () => {
    const store = new TeamChatSqliteStore(path);
    stores.push(store);
    return store;
  };
  return { path, open, store: open() };
}

function room(roomId: string) {
  return teamRoomSchema.parse({
    roomId,
    name: "Team",
    createdAt: 1,
    updatedAt: 2,
    status: "running",
    project: {
      workspaceKey: "/project",
      workspacePath: "/project",
      isolation: "worktree",
      executionBindingId: "tree",
    },
  });
}

function member(memberId: string, overrides: Partial<TeamMember> = {}) {
  return teamMemberSchema.parse({
    memberId,
    displayName: memberId,
    roleName: memberId,
    status: "working",
    updatedAt: 2,
    boundSessionId: "session-" + memberId,
    activeTaskSummary: "working",
    lastFailureSource: { kind: "invite", seq: 3 },
    lastTurnMessageId: "message-" + memberId,
    ...overrides,
  });
}

test("reopening a closed observer retains its invitation and checkout without touching a live owner", async (t) => {
  const { store, open } = await fixture(t);
  const original = room("one");
  store.createRoom(original, [member("chief")]);
  const release = store.tryEnterRoomTurn("one", "chief")!;
  const second = open();
  assert.equal(second.listMembers("one")[0]?.status, "working");
  assert.equal(second.getRoom("one")?.revision, original.revision);
  store.close();
  const reopened = open();
  assert.doesNotThrow(release);
  const next = reopened.getRoomSnapshot("one")!;
  assert.equal(next.room.status, "idle");
  assert.equal(next.room.revision, original.revision + 1);
  assert.deepEqual(next.room.project, original.project);
  assert.equal(next.members[0]?.status, "failed");
  assert.equal(next.members[0]?.lastErrorCode, "member_turn_unconfirmed");
  assert.deepEqual(next.members[0]?.lastFailureSource, { kind: "invite", seq: 3 });
  assert.equal(next.members[0]?.lastTurnMessageId, "message-chief");
  assert.equal(next.members[0]?.boundSessionId, "session-chief");
  assert.equal(next.members[0]?.activeTaskSummary, undefined);
  assert.deepEqual(next.messages, []);
  assert.deepEqual(open().getRoomSnapshot("one"), next);
});

test("a detached pending approval stays actionable, while another member's live turn remains untouched", async (t) => {
  const { store, open } = await fixture(t);
  const original = { ...room("one"), status: "paused_approval" as const };
  store.createRoom(original, [member("chief", { status: "awaiting_approval" }), member("live")]);
  const approval = teamApprovalSchema.parse({
    approvalId: "a",
    roomId: "one",
    memberId: "chief",
    childSessionId: "session-chief",
    interactionId: "p",
    title: "review",
    createdAt: 3,
  });
  store.upsertApproval(approval);
  const release = store.tryEnterRoomTurn("one", "live")!;
  const snapshot = open().getRoomSnapshot("one")!;
  assert.equal(snapshot.room.status, "paused_approval");
  assert.deepEqual(snapshot.approvals, [approval]);
  assert.equal(snapshot.members[0]?.lastErrorCode, "member_turn_unconfirmed");
  assert.deepEqual(snapshot.members[1], member("live"));
  release();
});

test("current delegated call and member become checkable atomically without changing completed siblings", async (t) => {
  const { store, open, path } = await fixture(t);
  store.createRoom(room("one"), [
    member("a", { lastFailureSource: { kind: "call", callId: "current" } }),
    member("b", { status: "done" }),
  ]);
  const active = teamCallSchema.parse({
    roomId: "one",
    callId: "current",
    batchId: "batch",
    callerMemberId: "chief",
    targetMemberId: "a",
    goal: "review",
    startedAt: 1,
    status: "running",
    attempt: 3,
  });
  const done = {
    ...active,
    callId: "done",
    targetMemberId: "b",
    status: "done" as const,
    resultSummary: "done",
  };
  store.upsertCall(active);
  store.upsertCall(done);
  store.close();
  const raw = new DatabaseSync(path);
  try {
    raw.exec(
      "CREATE TRIGGER interrupt_recovery BEFORE UPDATE ON team_rooms BEGIN SELECT RAISE(ABORT, 'test-interrupted'); END;",
    );
    assert.throws(open, /test-interrupted/);
    for (const table of ["team_members", "team_calls"]) {
      assert.equal(
        raw
          .prepare(
            "SELECT COUNT(*) AS n FROM " +
              table +
              " WHERE json_extract(data_json,'$.errorCode')='member_turn_unconfirmed' OR json_extract(data_json,'$.lastErrorCode')='member_turn_unconfirmed'",
          )
          .get()?.n,
        0,
      );
    }
    raw.exec("DROP TRIGGER interrupt_recovery");
  } finally {
    raw.close();
  }
  const next = open().getRoomSnapshot("one")!;
  const checkpoint = resolveTeamCheckpoint(next.members, next.calls);
  assert.deepEqual(checkpoint.doneCalls, [done]);
  assert.equal(checkpoint.blockedCalls[0]?.callId, "current");
  assert.equal(checkpoint.blockedCalls[0]?.attempt, 3);
  assert.equal(checkpoint.blockedCalls[0]?.errorCode, "member_turn_unconfirmed");
});

test("reopen skips archived, unbound, changed-segment and deletion-owned rooms", async (t) => {
  const { store, open } = await fixture(t);
  const names = ["archived", "unbound", "changed", "claimed", "deleting", "different-tree"];
  for (const id of names) {
    store.createRoom(room(id), [member(id, id === "unbound" ? { boundSessionId: undefined } : {})]);
  }
  store.updateRoom({ ...room("archived"), archivedAt: 3 });
  store.updateRoom({ ...room("changed"), partIndex: 2 });
  store.updateRoom({
    ...room("different-tree"),
    project: { ...room("different-tree").project!, executionBindingId: "new" },
  });
  store.claimRoomDeletion("claimed");
  store.beginRoomDeletion("deleting", () => {});
  const before = names.map((id) => store.getRoomSnapshot(id));
  const observer = open();
  assert.deepEqual(
    names.map((id) => observer.getRoomSnapshot(id)),
    before,
  );
});
