import assert from "node:assert/strict";
import test from "node:test";
import { ToolScheduler, type ToolDependency } from "./scheduler.js";

const read = (id: string): ToolDependency => ({
  toolCallId: id as never,
  toolName: "Read",
  dependsOn: [],
  readOnly: true,
  concurrentSafe: true,
  sideEffectScope: "none",
});
test("parallel stages retain barriers and do not split at the concurrency limit", () => {
  const scheduler = new ToolScheduler({ maxConcurrency: 2 });
  const schedule = scheduler.schedule([
    read("A"),
    read("B"),
    read("C"),
    {
      ...read("write"),
      toolName: "Write",
      readOnly: false,
      concurrentSafe: false,
      sideEffectScope: "workspace",
    },
    read("after"),
  ]);
  assert.deepEqual(schedule.parallelGroups, [["A", "B", "C"], ["write"], ["after"]]);
});
test("approval, interaction and terminal tools are isolated even when marked concurrentSafe", () => {
  for (const flag of [
    "needsApproval",
    "requiresUserInteraction",
    "stopTurnOnSuccess",
    "alwaysAsk",
  ] as const) {
    assert.deepEqual(
      new ToolScheduler().schedule([
        read("before"),
        { ...read("barrier"), [flag]: true },
        read("after"),
      ]).parallelGroups,
      [["before"], ["barrier"], ["after"]],
    );
  }
});

test("session_todo TodoWrite does not block workspace reads while serializing TodoWrite/TodoRead", () => {
  const todoWrite = (id: string): ToolDependency => ({
    toolCallId: id as never,
    toolName: "TodoWrite",
    dependsOn: [],
    resourceDomain: "session_todo",
    readOnly: false,
    concurrentSafe: false,
    sideEffectScope: "session",
    needsApproval: false,
  });
  const todoRead = (id: string): ToolDependency => ({
    toolCallId: id as never,
    toolName: "TodoRead",
    dependsOn: [],
    resourceDomain: "session_todo",
    readOnly: true,
    concurrentSafe: true,
    sideEffectScope: "none",
    needsApproval: false,
  });
  const schedule = new ToolScheduler().schedule([
    todoWrite("todo-1"),
    read("read-1"),
    read("read-2"),
  ]);
  assert.deepEqual(schedule.parallelGroups, [["todo-1", "read-1", "read-2"]]);

  const todoOrdered = new ToolScheduler().schedule([
    todoWrite("todo-1"),
    todoRead("todo-read"),
    todoWrite("todo-2"),
    read("read-1"),
  ]);
  assert.deepEqual(todoOrdered.parallelGroups, [["todo-1", "read-1"], ["todo-read"], ["todo-2"]]);
  assert.deepEqual(
    todoOrdered.items.find((item) => item.toolCallId === "todo-read")?.effectiveDependencies,
    ["todo-1"],
  );
  assert.deepEqual(
    todoOrdered.items.find((item) => item.toolCallId === "todo-2")?.effectiveDependencies,
    ["todo-read"],
  );
});

test("workspace exclusive depends only on workspace readers and not independent session_todo work", () => {
  const schedule = new ToolScheduler().schedule([
    read("read-1"),
    {
      toolCallId: "todo-1" as never,
      toolName: "TodoWrite",
      dependsOn: [],
      resourceDomain: "session_todo",
      readOnly: false,
      concurrentSafe: false,
      sideEffectScope: "session",
      needsApproval: false,
    },
    {
      ...read("write-1"),
      toolName: "Write",
      readOnly: false,
      concurrentSafe: false,
      sideEffectScope: "workspace",
    },
    read("read-2"),
  ]);
  assert.deepEqual(schedule.parallelGroups, [["read-1", "todo-1"], ["write-1"], ["read-2"]]);
  assert.deepEqual(
    schedule.items.find((item) => item.toolCallId === "write-1")?.effectiveDependencies,
    ["read-1"],
  );
  assert.deepEqual(
    schedule.items.find((item) => item.toolCallId === "read-2")?.effectiveDependencies,
    ["write-1"],
  );
});
