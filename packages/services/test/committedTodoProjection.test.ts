import assert from "node:assert/strict";
import test from "node:test";
import { Emitter } from "@lcode/rpc";
import type { LCodeStreamEvent } from "@lcode/shared";
import type { LCodeAgentServiceEvent } from "#src/domains/session/agent-host/lcodeAgent.js";
import { createLCodeTaskServiceAdapter } from "#src/domains/session/agent-host/lcodeTaskServiceAdapter.js";

test("legacy task subscriptions publish only completed main-agent plans", () => {
  const upstream = new Emitter<LCodeAgentServiceEvent>();
  type Options = Parameters<typeof createLCodeTaskServiceAdapter>[0];
  const disposable = () => ({ dispose() {} });
  const service = createLCodeTaskServiceAdapter({
    lcodeAgentService: {
      onDynamicSessionEvent: () => upstream.event,
      disposeAll() {},
    } as unknown as Options["lcodeAgentService"],
    taskIndexRepo: { close() {} } as Options["taskIndexRepo"],
    taskIndexSyncer: {
      onSessionTerminalEvent: disposable,
      onSessionReadyEvent: disposable,
      disposeAll() {},
    } as unknown as Options["taskIndexSyncer"],
  });
  const events: LCodeStreamEvent[] = [];
  const subscription = service.onDynamicTaskEvent({
    workspacePath: "/fixture",
    taskId: "fixture",
    deliveryKind: "replayable",
  })((event) => events.push(event));
  function update(payload: Record<string, unknown>) {
    upstream.fire({
      type: "session.event",
      event: { type: "tool.updated", sessionId: "fixture", traceId: "trace", payload },
    } as LCodeAgentServiceEvent);
  }
  try {
    const todos = [{ content: "fixture", priority: "medium", status: "pending" }];
    update({ toolCallId: "rejected", toolName: "TodoWrite", input: { todos } });
    update({
      toolCallId: "rejected",
      result: { success: false, content: JSON.stringify({ todos }) },
    });
    update({ toolCallId: "clear", toolName: "TodoWrite", input: { todos } });
    update({
      toolCallId: "clear",
      result: { success: true, content: JSON.stringify({ todos: [] }) },
    });
    update({ toolCallId: "old", toolName: "update_plan", input: { todos } });
    update({ toolCallId: "old", result: { success: true, content: "Plan updated" } });
    update({ toolCallId: "child", source: "subagent", toolName: "TodoWrite", input: { todos } });
    update({
      toolCallId: "child",
      source: "subagent",
      result: { success: true, content: JSON.stringify({ todos }) },
    });
    assert.deepEqual(
      events
        .filter((event) => event.type === "plan")
        .map((event) => event.steps.map((step) => step.title)),
      [[], ["fixture"]],
    );
  } finally {
    subscription.dispose();
    service.disposeAll();
    upstream.dispose();
  }
});
