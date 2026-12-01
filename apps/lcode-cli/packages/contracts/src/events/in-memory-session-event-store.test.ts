import assert from "node:assert/strict";
import test from "node:test";
import type { SessionId } from "../interfaces/shared.js";
import { createInMemorySessionEventStore } from "./in-memory-session-event-store.js";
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
