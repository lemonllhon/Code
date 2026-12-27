import assert from "node:assert/strict";
import { StatementSync } from "node:sqlite";
import test from "node:test";
import {
  teamApprovalSchema,
  teamGoalSchema,
  teamMemberSchema,
  teamMessageSchema,
  teamRoomSchema,
} from "@lcode/shared";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";

function room(id: string, updatedAt: number, workspaceKey = "alpha", archivedAt?: number) {
  return teamRoomSchema.parse({
    roomId: id,
    name: id,
    project: { workspaceKey, workspacePath: "/fixture", isolation: "shared" },
    createdAt: 1,
    updatedAt,
    ...(archivedAt === undefined ? {} : { archivedAt }),
  });
}

test("room list keeps summary fields, filters, sequence and member order", (t) => {
  const store = new TeamChatSqliteStore(":memory:");
  t.after(() => store.close());
  const active = room("active", 60);
  const empty = room("empty", 10, "beta");
  const archived = room("archived", 100, "alpha", 100);
  const members = ["z", "a"].map((id, i) =>
    teamMemberSchema.parse({
      memberId: id,
      displayName: id,
      roleName: id,
      updatedAt: 1,
      ...(i === 0 ? { status: "rate_limited" } : {}),
    }),
  );
  store.createRoom(active, members);
  store.createRoom(empty, []);
  store.createRoom(archived, []);
  store.upsertGoal(
    active.roomId,
    teamGoalSchema.parse({
      id: "g",
      title: "目标",
      objective: "交付",
      updatedAt: 1,
      currentStageIndex: 1,
      stages: [
        { id: "s1", title: "准备" },
        { id: "s2", title: "验收" },
      ],
    }),
    [],
  );
  for (const [i, status] of ["pending", "approved", "pending", "rejected"].entries()) {
    store.upsertApproval(
      teamApprovalSchema.parse({
        approvalId: String(i),
        roomId: "active",
        memberId: "z",
        interactionId: String(i),
        title: "确认",
        createdAt: i,
        status,
      }),
    );
  }
  const text = "中".repeat(78) + "😀结尾";
  for (const [i, body] of ["旧消息", text].entries()) {
    store.appendMessage(
      "active",
      teamMessageSchema.parse({
        roomId: "active",
        messageId: String(i),
        seq: i + 1,
        senderName: "组员",
        senderType: "member",
        envelope: "visible",
        text: body,
        createdAt: 5 - i,
      }),
    );
  }
  const summary = {
    room: store.getRoom("active"),
    members,
    activeGoalTitle: "目标",
    activeGoalStageLabel: "2/2 · 验收",
    pendingApprovalCount: 2,
    rateLimitedMemberCount: 1,
    lastMessagePreview: "组员: " + "中".repeat(78) + "😀",
    lastMessageAt: 4,
    latestSeq: 2,
  };
  assert.deepEqual(store.listRooms(), [
    summary,
    { room: empty, members: [], pendingApprovalCount: 0, rateLimitedMemberCount: 0, latestSeq: 0 },
  ]);
  assert.deepEqual(store.listRooms({ workspaceKey: "alpha" }), [summary]);
  assert.deepEqual(
    store.listRooms({ workspaceKey: "alpha", includeArchived: true }).map((s) => s.room.roomId),
    ["archived", "active"],
  );
  assert.deepEqual(store.listRooms({ workspaceKey: "missing" }), []);
});

for (const count of [1, 50]) {
  test(`reading ${count} room summaries executes one query`, (t) => {
    const store = new TeamChatSqliteStore(":memory:");
    t.after(() => store.close());
    for (let i = 0; i < count; i++) store.createRoom(room(String(i), i + 1), []);
    const all = t.mock.method(StatementSync.prototype, "all");
    const get = t.mock.method(StatementSync.prototype, "get");
    assert.equal(store.listRooms().length, count);
    assert.equal(all.mock.callCount() + get.mock.callCount(), 1);
  });
}
