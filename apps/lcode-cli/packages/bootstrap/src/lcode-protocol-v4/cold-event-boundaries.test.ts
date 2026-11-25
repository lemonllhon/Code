import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { insertAtDurableTurnBoundaries } from "./cold-event-boundaries.js";
import { mergeColdConversationEvents } from "./cold-event-merge.js";

function event(index: number, turnId = "turn-1"): SessionEvent {
  return {
    id: `event-${index}` as SessionEvent["id"],
    sessionId: "session-1" as SessionEvent["sessionId"],
    turnId: turnId as SessionEvent["turnId"],
    type: "future_source_event" as SessionEvent["type"],
    timestamp: new Date(index),
    sequenceNumber: index,
    traceId: "trace-1" as SessionEvent["traceId"],
    payload: { index },
  };
}

for (const position of ["prefix", "tail", "trailing"] as const) {
  test(`cold replay retains a large ${position} event group in order`, () => {
    const first = event(0);
    const last = event(1);
    const events = Array.from({ length: 180_000 }, (_, index) => event(index + 2));
    const merged = insertAtDurableTurnBoundaries({
      durableEvents: [first, last],
      turnPrefixEvents: new Map(position === "prefix" ? [["turn-1", events]] : []),
      turnTailEvents: new Map(position === "tail" ? [["turn-1", events]] : []),
      trailingEvents: position === "trailing" ? events : [],
    });
    assert.equal(merged.length, events.length + 2);
    const start = position === "prefix" ? 0 : 2;
    for (let index = 0; index < events.length; index++)
      assert.equal(merged[start + index], events[index]);
    assert.equal(merged[position === "prefix" ? events.length : 0], first);
    assert.equal(merged[position === "prefix" ? events.length + 1 : 1], last);
    assert.equal(events.length, 180_000);
  });
}

test("cold replay preserves mixed durable turn boundaries and trailing event order", () => {
  const events = Array.from({ length: 8 }, (_, index) =>
    event(index, index === 1 ? "turn-2" : "turn-1"),
  );
  const merged = insertAtDurableTurnBoundaries({
    durableEvents: events.slice(0, 3),
    turnPrefixEvents: new Map([
      ["turn-1", [events[3]!]],
      ["turn-2", [events[4]!]],
    ]),
    turnTailEvents: new Map([
      ["turn-1", [events[5]!]],
      ["missing", [events[6]!]],
    ]),
    trailingEvents: [events[7]!],
  });
  assert.deepEqual(merged, [
    events[3],
    events[0],
    events[4],
    events[1],
    events[2],
    events[5],
    events[7],
  ]);
});

test("a large recovered conversation merges without losing unclassified historical facts", () => {
  const events = Array.from({ length: 180_000 }, (_, index) => event(index + 1));
  const merged = mergeColdConversationEvents({
    sessionId: "session-1",
    messages: [],
    memoryEvents: events,
  });
  assert.equal(merged.events.length, events.length + 1);
  assert.equal(merged.events[0]!.type, SessionEventType.SessionCreated);
  assert.deepEqual(merged.events[1]!.payload, { index: 1 });
  assert.deepEqual(merged.events.at(-1)!.payload, { index: events.length });
  assert.equal(merged.events.at(-1)!.sequenceNumber, merged.events.length);
  assert.ok(
    merged.diagnostics.some(
      (diagnostic) => diagnostic.code === "cold_merge.unclassified_event_preserved",
    ),
  );
});

test("cold replay keeps checkpoints and diagnoses only unclassified facts", () => {
  const checkpoint: SessionEvent = { ...event(1), type: SessionEventType.CheckpointCreated };
  const unknown = event(2);
  const merged = mergeColdConversationEvents({
    sessionId: "session-1",
    messages: [],
    memoryEvents: [checkpoint, unknown],
  });
  const [retained] = merged.events.filter((candidate) => candidate.type === checkpoint.type);
  assert.ok(retained);
  assert.deepEqual(retained, { ...checkpoint, sequenceNumber: retained.sequenceNumber });
  assert.deepEqual(
    merged.diagnostics.find(
      (diagnostic) => diagnostic.code === "cold_merge.unclassified_event_preserved",
    )?.eventTypes,
    { [unknown.type]: 1 },
  );
});
