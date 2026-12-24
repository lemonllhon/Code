import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { teamRoomSchema, teamTaskSchema, type TeamCall, type TeamTask } from "@lcode/shared";
import { TeamChatSqliteStore } from "./adapters/sqliteStore.js";

const call: TeamCall = {
  roomId: "one",
  callId: "review",
  batchId: "batch",
  callerMemberId: "chief",
  targetMemberId: "reviewer",
  goal: "检查接口契约",
  status: "running",
  attempt: 1,
  startedAt: 1,
};

function fixture(t: TestContext, ...roomIds: string[]) {
  const store = new TeamChatSqliteStore(":memory:");
  t.after(() => store.close());
  for (const roomId of roomIds) {
    store.createRoom(
      teamRoomSchema.parse({ roomId, name: roomId, createdAt: 1, updatedAt: 1 }),
      [],
    );
  }
  return store;
}

test("only the current attempt that completes a batch can trigger its summary", (t) => {
  const store = fixture(t, "one");
  const retry = { ...call, attempt: 2 };
  const sibling = { ...call, callId: "other", targetMemberId: "other" };
  store.upsertCall(retry);
  store.upsertCall(sibling);
  assert.equal(store.finishCall({ ...call, status: "done" }), false);
  assert.equal(store.listCalls("one").find((c) => c.callId === call.callId)?.attempt, 2);
  assert.equal(store.finishCall({ ...sibling, status: "done" }), false);
  assert.equal(store.finishCall({ ...retry, status: "done" }), true);
  assert.equal(store.finishCall({ ...retry, status: "done" }), false);
});

test("long goals and results remain valid on a queued task without shortening the call", (t) => {
  const store = fixture(t, "one");
  const goal = "检查".repeat(300);
  const resultSummary = "符合预期".repeat(750);
  store.upsertCall({ ...call, goal, status: "queued" });
  const queued = teamTaskSchema.parse(store.listTasks("one")[0]);
  assert.equal(queued.status, "active");
  assert.ok(goal.startsWith(queued.title));
  const done = { ...call, goal, resultSummary, status: "done" as const, endedAt: 2 };
  store.upsertCall(done);
  const snapshot = store.getRoomSnapshot("one")!;
  assert.deepEqual(snapshot.calls, [done]);
  assert.equal(snapshot.tasks.length, 1);
  const task = teamTaskSchema.parse(snapshot.tasks[0]);
  assert.equal(task.resultSummary, resultSummary.slice(0, 2000));
});

test("each call updates one task immediately across failures, retry and settlement", (t) => {
  const store = fixture(t, "one", "two");
  store.upsertCall(call, "审查接口");
  const [first] = store.listTasks("one");
  assert.ok(first);
  assert.equal(first.taskId, "task_review");
  assert.equal(first.ownerMemberId, call.targetMemberId);
  assert.equal(first.status, "active");
  assert.equal(first.title, "审查接口");

  const notes = [{ text: "保留这条备注", createdAt: 2 }];
  const edited = {
    ...first,
    title: "调整后的标题",
    notes,
    progress: "已检查请求参数",
    updatedAt: 2,
  };
  store.upsertTask(edited);
  const manual = store.upsertTask({ ...edited, taskId: "manual", status: "review" });
  store.upsertCall({ ...call, roomId: "two" });
  const otherRoom = store.listTasks("two");
  assert.equal(otherRoom[0]?.title, call.goal);
  const sibling = { ...call, callId: "test", targetMemberId: "tester", goal: "测试" };
  store.upsertCall(sibling);

  for (const [i, status] of (["failed", "paused", "rate_limited"] as const).entries()) {
    store.upsertCall({ ...call, status, attempt: i + 1, endedAt: 3 + i });
    const snapshot = store.getRoomSnapshot("one", 1)!;
    assert.equal(snapshot.tasks.find((task) => task.taskId === first.taskId)?.status, "blocked");
    // 整批仍有成员在运行，不能等批次收口才刷新失败卡，重试也要在原卡上立即恢复。
    assert.equal(snapshot.tasks.find((task) => task.taskId === "task_test")?.status, "active");
    store.upsertCall({ ...call, attempt: i + 2 });
    const retried: TeamTask | undefined = store
      .listTasks("one")
      .find((task) => task.taskId === first.taskId);
    assert.ok(retried);
    assert.deepEqual(retried, { ...edited, updatedAt: retried.updatedAt });
  }

  store.upsertCall({ ...call, status: "done", attempt: 4, endedAt: 6, resultSummary: "已核对" });
  store.upsertCall({ ...sibling, status: "cancelled", endedAt: 7 });
  const tasks = store.getRoomSnapshot("one")!.tasks;
  assert.deepEqual(store.getRoomSnapshot("one", 1)!.tasks, tasks);
  assert.equal(tasks.length, 3);
  const done = teamTaskSchema.parse(tasks.find((task) => task.taskId === first.taskId));
  assert.equal(done.status, "done");
  assert.equal(done.resultSummary, "已核对");
  assert.deepEqual(done.notes, notes);
  assert.equal(tasks.find((task) => task.taskId === "task_test")?.status, "cancelled");
  assert.deepEqual(
    tasks.find((task) => task.taskId === "manual"),
    manual,
  );
  assert.deepEqual(store.listTasks("two"), otherRoom);
});
