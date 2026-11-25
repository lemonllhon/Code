import assert from "node:assert/strict";
import test from "node:test";
import {
  createInMemorySessionEventStore,
  SessionEventType,
  type SessionEvent,
} from "@lcode/contracts";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import { onSessionEvent } from "./server-operations.js";
import type { LCodeProtocolSessionRecord } from "./server-types.js";
import { V4_NOTIFICATIONS } from "@lcode/shared/lcode-protocol-v4";

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: child output stays live when opened midway through its existing parent runtime`, async () => {
    const f = childHistoryFixture();
    const onlineFrames: unknown[] = [];
    f.context.notify = (notification) => {
      if (notification.method === V4_NOTIFICATIONS.conversationFrame)
        onlineFrames.push(notification.params);
    };
    f.messages.splice(1);
    const eventStore = createInMemorySessionEventStore();
    const parent = {
      app: { sessionId: "parent", runtime: {} },
      eventStore,
      stateRevision: 0,
      workspace: {
        workspacePath: "fixture",
        workspaceKey: "fixture",
        workspaceIdentity: "fixture",
      },
    } as unknown as LCodeProtocolSessionRecord;
    f.context.sessions.set("parent", parent);
    const gateway = createConversationV4Gateway(f.context);
    f.context.v4Gateway = gateway;
    let sequence = 0;
    const emit = async (type: SessionEventType, payload: unknown, notify = true) => {
      const event = await eventStore.append({
        id: `child-${++sequence}`,
        sessionId: f.sessionId,
        turnId: "turn",
        traceId: "fixture",
        type,
        payload,
        sequenceNumber: 0,
        timestamp: new Date(sequence),
      } as SessionEvent);
      if (notify) onSessionEvent(f.context, parent, event);
      return event;
    };
    try {
      await emit(SessionEventType.TurnStarted, { input: "history input", messageId: "user" });
      await emit(SessionEventType.ModelRequest, {
        assistantMessageId: "assistant",
        messages: [],
        tools: [],
      });
      await emit(SessionEventType.ModelStreaming, {
        kind: "text_delta",
        delta: "before open",
        assistantMessageId: "assistant",
      });
      const subscription = await gateway.subscribe({
        topic: `conversation/${f.sessionId}`,
        connectionId: "fixture",
        clientMode,
      });
      gateway.setConnectionFlowState({ connectionId: "fixture", state: "saturated" });
      const missed = await emit(
        SessionEventType.ModelStreaming,
        {
          kind: "text_delta",
          delta: " and recovered from the original store",
          assistantMessageId: "assistant",
        },
        false,
      );
      await emit(SessionEventType.ModelStreaming, {
        kind: "text_delta",
        delta: " and live after open",
        assistantMessageId: "assistant",
      });
      await emit(SessionEventType.ToolCallScheduled, {
        toolCallId: "read",
        toolName: "Read",
        input: { file_path: "fixture.ts" },
      });
      await emit(SessionEventType.ToolCallStarted, {
        toolCallId: "read",
        toolName: "Read",
        input: { file_path: "fixture.ts" },
        startedAt: 5,
      });
      await emit(SessionEventType.ToolCallResult, {
        toolCallId: "read",
        result: { success: true, content: "specific tool output" },
        duration: 1,
      });
      await gateway.waitForProjectionEventCommit(f.sessionId, missed.id, {
        signal: AbortSignal.timeout(5000),
      });
      gateway.setConnectionFlowState({ connectionId: "fixture", state: "drained" });
      assert.match(JSON.stringify(onlineFrames), /recovered from the original store/);
      const result = await gateway.rowsRange({ sessionId: f.sessionId, limit: 100, clientMode });
      assert.match(
        JSON.stringify(result),
        /before open and recovered from the original store and live after open/,
      );
      assert.match(JSON.stringify(result), /specific tool output/);
      assert.equal(f.context.sessions.size, 1);
      assert.equal(f.appCreations(), 0);
      gateway.unsubscribe({
        topic: `conversation/${f.sessionId}`,
        connectionId: "fixture",
        subscriptionId: subscription.ack.subscriptionId,
      });
    } finally {
      gateway.dispose();
    }
  });
}
