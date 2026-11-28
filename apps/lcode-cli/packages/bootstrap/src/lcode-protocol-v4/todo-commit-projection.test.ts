import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type MessageWithParts,
  type SessionEvent,
  type SessionProjection,
} from "@lcode/contracts";
import { buildTodoGroups } from "../lcode-protocol/session-todo-groups.js";
import { ProductProjection } from "./product-projection.js";

const todo = { content: "verify fixture", priority: "medium", status: "in_progress" };
for (const replay of [false, true]) {
  test(`a failed or pending write preserves the committed plan and an empty success clears it (replay=${replay})`, () => {
    const projection = new ProductProjection("fixture", "epoch");
    let sequenceNumber = 0;
    if (replay) projection.beginHydrationReplay();
    function apply(type: SessionEvent["type"], payload: unknown) {
      const event = {
        id: `event-${++sequenceNumber}`,
        sessionId: "fixture",
        traceId: "trace",
        turnId: "turn",
        timestamp: new Date(sequenceNumber),
        sequenceNumber,
        type,
        payload,
      } as SessionEvent;
      if (replay) projection.applyHydrationEvent(event);
      else projection.applyEvent(event);
    }
    const schedule = (toolCallId: string, todos: unknown[]) =>
      apply(SessionEventType.ToolCallScheduled, {
        toolCallId,
        toolName: "TodoWrite",
        input: { todos },
      });
    const finish = (toolCallId: string, success: boolean, output: unknown) =>
      apply(SessionEventType.ToolCallResult, {
        toolCallId,
        result: { success, content: JSON.stringify(output) },
        duration: 1,
      });
    apply(SessionEventType.TurnStarted, { turnNumber: 1, input: "fixture", messageId: "user" });
    schedule("initial", [todo]);
    assert.equal(projection.getSnapshot().plan, null);
    finish("initial", true, { todos: [todo] });
    const saved = projection.getSnapshot().plan;
    assert.equal(saved?.items[0]?.content, todo.content);
    schedule("rejected", [{ ...todo, status: "completed" }]);
    finish("rejected", false, "write failed");
    assert.deepEqual(projection.getSnapshot().plan, saved);
    schedule("cancelled", []);
    apply(SessionEventType.ToolCallError, {
      toolCallId: "cancelled",
      error: { type: "tool_cancelled", code: "TOOL_CANCELLED", message: "fixture" },
    });
    assert.deepEqual(projection.getSnapshot().plan, saved);
    schedule("clear", [todo]);
    finish("clear", true, { todos: [], oldTodos: [todo] });
    assert.deepEqual(projection.getSnapshot().plan?.items, []);
    if (replay) projection.completeHydrationReplay();
  });
}

test("restored history groups ignore uncommitted TodoWrite inputs", () => {
  const messages = [
    {
      info: { role: "assistant", time: { created: 1 } },
      parts: ["pending", "running", "error", "completed"].map((status) => ({
        type: "tool",
        tool: "TodoWrite",
        state: {
          status,
          input: { todos: [{ ...todo, content: status }] },
          output: JSON.stringify({ todos: [{ ...todo, content: "committed" }] }),
          time: { start: 1, end: 2 },
        },
      })),
    },
  ] as unknown as MessageWithParts[];
  const groups = buildTodoGroups(messages, [], {} as SessionProjection);
  assert.deepEqual(
    groups.flatMap((group) => group.todos.map((item) => item.content)),
    ["committed"],
  );
});
