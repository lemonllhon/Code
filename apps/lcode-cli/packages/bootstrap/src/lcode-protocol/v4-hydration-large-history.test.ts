import assert from "node:assert/strict";
import test from "node:test";
import { EventReducer, SessionEventType, type SessionEvent } from "@lcode/contracts";
import { ConversationV4Gateway } from "../lcode-protocol-v4/v4-gateway.js";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";
import { createV4HydrationHost } from "./v4-bridge-hydration.js";
import type { LCodeProtocolSessionRecord } from "./server-types.js";

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    `${clientMode}: live existing publisher loads a large streaming history before subscribing`,
    { timeout: 30_000 },
    async () => {
      const f = childHistoryFixture();
      f.messages.splice(0);
      const event = (
        index: number,
        type: SessionEvent["type"],
        payload: unknown,
      ): SessionEvent => ({
        id: `event-${index}` as SessionEvent["id"],
        sessionId: f.sessionId,
        turnId: "live-turn" as SessionEvent["turnId"],
        traceId: "trace-fixture" as SessionEvent["traceId"],
        timestamp: new Date(index),
        sequenceNumber: index,
        type,
        payload,
      });
      const start = event(1, SessionEventType.TurnStarted, {
        turnNumber: 1,
        messageId: "live-user",
        input: "fixture",
      });
      const events = [
        start,
        ...Array.from({ length: 180_000 }, (_, index) =>
          event(index + 2, SessionEventType.ModelStreaming, {
            kind: "text_delta",
            delta: ".",
            assistantMessageId: "live-assistant",
            done: false,
          }),
        ),
      ];
      const projection = new EventReducer().reduce([]);
      const record = {
        workspace: { workspacePath: "fixture", workspaceKey: "fixture" },
        stateRevision: 1,
        eventStore: {
          getEvents: async () => [...events],
          getLatestSequenceNumber: async () => events.length,
        },
        app: {
          runtime: {
            getSessionModelSelection: () => undefined,
            getProjection: async () => projection,
          },
        },
      } as unknown as LCodeProtocolSessionRecord;
      f.context.sessions.set(f.sessionId, record);
      const hydration = createV4HydrationHost(f.context, undefined);
      const errors: unknown[] = [];
      const debug: string[] = [];
      let loadedCount = 0;
      const gateway = new ConversationV4Gateway({
        sessionExists: (id) => f.context.sessions.has(id),
        emitWireFrame() {},
        executeCommand: async () => assert.fail("a read subscription cannot execute a command"),
        loadPersistedEvents: async (...args) => {
          const loaded = await hydration.loadPersistedEvents!(...args);
          loadedCount = loaded.events.length;
          assert.equal(loaded.sourceEventSeq, events.length);
          return loaded;
        },
        onDebug: (message) => debug.push(message),
        onError: (_scope, error) => errors.push(error),
      });
      try {
        gateway.ingest(f.sessionId, start);
        const subscribed = await gateway.subscribe({
          topic: `conversation/${f.sessionId}`,
          connectionId: "fixture",
          clientMode,
        });
        assert.equal(subscribed.ack.openTiming?.sessionRuntimeState, "warm");
        assert.equal(
          loadedCount,
          events.length + 1,
          "loadPersistedEvents retains every active-turn fragment and the synthetic session seed",
        );
        assert.ok(
          debug.some((message) =>
            message.includes(
              "liveSessionAtStart=true existingPublisherAtStart=true persistedMessages=0",
            ),
          ),
        );
        assert.ok(gateway.hasConversationSubscribers(f.sessionId));
        assert.deepEqual(errors, []);
        assert.equal(f.context.sessions.get(f.sessionId), record);
        assert.equal(events.length, 180_001);
        assert.equal(f.appCreations(), 0);
      } finally {
        gateway.dispose();
      }
    },
  );
}
