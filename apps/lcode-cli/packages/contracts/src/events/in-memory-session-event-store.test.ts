import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId, TurnId } from "../interfaces/shared.js";
import { createInMemorySessionEventStore } from "./in-memory-session-event-store.js";
import { MAX_OPEN_TURN_TRANSIENT_EVENTS } from "./session-event-retention.js";
import { createSessionEvent, SessionEventType } from "./session.events.js";

test("an event range distinguishes pending publication, committed facts and discarded sequences", async () => {
  const store = createInMemorySessionEventStore();
  const sessionId = "fixture" as SessionId;
  const fact = () =>
    createSessionEvent(SessionEventType.SessionTitleUpdated, sessionId, { title: "fixture" });
  const first = await store.append(fact(), { pendingPublication: true });
  const second = await store.append(fact(), { pendingPublication: true });
  const third = await store.append(fact());
  assert.equal(store.getReplayableSequenceNumber(sessionId), 0);
  assert.deepEqual(await store.readSettledEventRange(sessionId, 0, 3), [
    { event: third, discarded: false },
  ]);
  store.settlePublication(first, true);
  assert.equal(store.getReplayableSequenceNumber(sessionId), 1);
  store.settlePublication(second, false);
  assert.equal(store.getReplayableSequenceNumber(sessionId), 3);
  assert.deepEqual(await store.readSettledEventRange(sessionId, 0, 2), [
    { event: first, discarded: false },
    { event: second, discarded: true },
  ]);
  assert.deepEqual(await store.readSettledEventRange("other" as SessionId, 0, 3), []);
});

test("appendBatch preserves explicit and auto sequence numbers and updates latestSequenceNumber", async () => {
  const store = createInMemorySessionEventStore();
  const sessionId = "batch-session" as SessionId;
  const first = createSessionEvent(SessionEventType.SessionTitleUpdated, sessionId, {
    title: "first",
  });
  first.sequenceNumber = 5;
  const second = createSessionEvent(SessionEventType.SessionTitleUpdated, sessionId, {
    title: "second",
  });
  const stored = await store.appendBatch([first, second]);
  assert.equal(stored.length, 2);
  assert.equal(stored[0]?.sequenceNumber, 5);
  assert.equal(stored[1]?.sequenceNumber, 6);
  assert.equal(await store.getLatestSequenceNumber(sessionId), 6);
  assert.equal((await store.getEvents(sessionId)).length, 2);
});

test("turn-window trims oldest settled transient events during a long single turn while preserving durable facts", async () => {
  const store = createInMemorySessionEventStore({ maxRetainedTransient: 8 });
  const sessionId = "long-turn" as SessionId;
  const turnId = "turn-1" as TurnId;

  await store.append(
    createSessionEvent(
      SessionEventType.TurnStarted,
      sessionId,
      { turnNumber: 1, input: "go" },
      { turnId },
    ),
  );
  for (let index = 0; index < 12; index += 1) {
    const stored = await store.append(
      createSessionEvent(
        SessionEventType.ModelStreaming,
        sessionId,
        { chunk: `chunk-${index}`, isFinal: false },
        { turnId },
      ),
      { pendingPublication: true },
    );
    store.settlePublication(stored, true);
  }
  await store.append(
    createSessionEvent(SessionEventType.SessionTitleUpdated, sessionId, { title: "kept" }),
  );

  const stats = store.getStats();
  assert.equal(MAX_OPEN_TURN_TRANSIENT_EVENTS, 1024);
  const retainedTransient = stats.retainedTransient ?? -1;
  const evictedEvents = stats.evictedEvents ?? -1;
  assert.ok(
    retainedTransient >= 0 && retainedTransient <= 8,
    `expected <= 8, got ${retainedTransient}`,
  );
  assert.ok(evictedEvents >= 4, `expected evicted >= 4, got ${evictedEvents}`);
  assert.equal(await store.getLatestSequenceNumber(sessionId), 14);

  const events = await store.getEvents(sessionId);
  assert.equal(events.filter((event) => event.type === SessionEventType.TurnStarted).length, 1);
  assert.equal(
    events.filter((event) => event.type === SessionEventType.SessionTitleUpdated).length,
    1,
  );
  const streaming = events.filter((event) => event.type === SessionEventType.ModelStreaming);
  assert.equal(streaming.length, stats.retainedTransient);
  // 保留最新尾段，确保最旧的 chunk-0 已被淘汰而最新 chunk-11 仍驻留。
  assert.equal((streaming.at(-1)?.payload as { chunk?: string })?.chunk, "chunk-11");
  assert.ok(!streaming.some((event) => (event.payload as { chunk?: string })?.chunk === "chunk-0"));
});

test("pendingPublication transient events are never evicted before settling and trim once settled", async () => {
  const store = createInMemorySessionEventStore({ maxRetainedTransient: 4 });
  const sessionId = "pending-turn" as SessionId;
  const turnId = "turn-pending" as TurnId;

  const pending = [];
  for (let index = 0; index < 6; index += 1) {
    pending.push(
      await store.append(
        createSessionEvent(
          SessionEventType.ModelStreaming,
          sessionId,
          { chunk: `p-${index}`, isFinal: false },
          { turnId },
        ),
        { pendingPublication: true },
      ),
    );
  }

  // 所有事件都在途 pendingPublication，裁剪必须跳过它们。
  assert.equal(store.getStats().retainedTransient, 6);
  assert.equal(store.getStats().evictedEvents, 0);

  for (const event of pending) {
    store.settlePublication(event, true);
  }
  const settledStats = store.getStats();
  assert.ok((settledStats.retainedTransient ?? Number.POSITIVE_INFINITY) <= 4);
  assert.ok((settledStats.evictedEvents ?? 0) >= 2);
});

test("unbounded retention mode keeps all open-turn transient events without cap", async () => {
  const store = createInMemorySessionEventStore({ retention: "unbounded" });
  const sessionId = "unbounded-turn" as SessionId;
  const turnId = "turn-u" as TurnId;
  for (let index = 0; index < 20; index += 1) {
    await store.append(
      createSessionEvent(
        SessionEventType.ModelStreaming,
        sessionId,
        { chunk: `u-${index}`, isFinal: false },
        { turnId },
      ),
    );
  }
  assert.equal(store.getStats().retainedTransient, 20);
  assert.equal(store.getStats().evictedEvents, 0);
});
