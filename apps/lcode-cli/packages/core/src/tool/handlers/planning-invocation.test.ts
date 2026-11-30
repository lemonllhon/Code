import test from "node:test";
import assert from "node:assert/strict";
import { TodoWriteInputJsonSchema, TodoWriteInputSchema } from "@lcode/contracts";
import { createEnterPlanModeToolEntry, exitPlanModeToolEntry } from "./plan-mode.js";
import { todoWriteToolEntry } from "./todo.js";
import { serializeOutput } from "../executor/result-serialization.js";

test("planning descriptors match approval boundaries and parallel todo support", () => {
  for (const embeddedSearchEnabled of [true, false]) {
    const enter = createEnterPlanModeToolEntry({ embeddedSearchEnabled });
    assert.equal(enter.requiresUserInteraction, false);
    assert.doesNotMatch(enter.metadata.description, /REQUIRES user approval/i);
    assert.equal(enter.metadata.description.includes("`find`"), embeddedSearchEnabled);
    assert.match(enter.metadata.description, /ExitPlanMode/);
  }
  assert.equal(exitPlanModeToolEntry.requiresUserInteraction, true);
  assert.match(exitPlanModeToolEntry.metadata.description, /approval/i);
  assert.doesNotMatch(todoWriteToolEntry.metadata.description, /one item `in_progress` at a time/);
  assert.match(
    todoWriteToolEntry.metadata.description,
    /user-facing output language \(default Simplified Chinese/i,
  );
  assert.doesNotMatch(JSON.stringify(TodoWriteInputJsonSchema), /at most one item/i);
});

test("TodoWrite returns the committed list to the model without the superseded list", async () => {
  const oldTodos = [{ content: "old step", priority: "medium", status: "pending" }];
  const todos = ["A", "B"].map((content) => ({
    content,
    priority: "medium",
    status: "in_progress",
  }));
  const input = TodoWriteInputSchema.parse({ todos });
  const output = await todoWriteToolEntry.handler(input, {
    sessionId: "fixture",
    sessionStore: {
      readTodos: async () => oldTodos,
      updateTodos: async () => {},
    },
  } as never);
  assert.deepEqual(output, {
    oldTodos,
    todos,
    summary: { total: 2, pending: 0, inProgress: 2, completed: 0 },
  });
  const result = await serializeOutput(
    {} as never,
    output,
    todoWriteToolEntry,
    {} as never,
    "call",
    new AbortController().signal,
  );
  assert.deepEqual(JSON.parse(result.content), { todos });
});
