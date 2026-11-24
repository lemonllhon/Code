import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { MessageWithParts, SessionEvent } from "@lcode/contracts";
import type { RoutedTopicWireFrame } from "@lcode/shared/lcode-protocol-v4";
import { mergeColdConversationEvents } from "./cold-event-merge.js";
import { ConversationV4Gateway } from "./v4-gateway.js";

const child = "workflow-child";
const parent = "parent";
const turnId = "runtime-turn";
const topic = `conversation/${child}`;
const user = {
  info: { id: "user", role: "user", time: { created: 1 }, anchor: { turnId } },
  parts: [{ id: "prompt", type: "text", text: "Read the fixture" }],
} as unknown as MessageWithParts;
const assistant = {
  info: {
    id: "assistant",
    role: "assistant",
    time: { created: 3, completed: 4 },
    anchor: { turnId },
    parentID: "user",
  },
  parts: [{ id: "thought", type: "reasoning", text: "fixture thought" }],
} as unknown as MessageWithParts;

function fact(sequenceNumber: number, type: SessionEvent["type"], payload: unknown) {
  return {
    id: `event-${sequenceNumber}`,
    sessionId: child,
    traceId: "trace",
    turnId,
    sequenceNumber,
    timestamp: new Date(sequenceNumber * 1000),
    type,
    payload,
  } as SessionEvent;
}

const title = fact(1, "session_title_updated", { title: child });
const started = fact(2, "turn_started", {
  turnNumber: 1,
  input: "Read the fixture",
  messageId: "user",
});
const stream = (sequenceNumber: number, delta = "fixture thought") =>
  fact(sequenceNumber, "model_streaming", {
    kind: "reasoning_delta",
    delta,
    done: false,
    assistantMessageId: "assistant",
  });
const terminal = (sequenceNumber: number) =>
  fact(sequenceNumber, "turn_complete", {
    resultType: "success",
    response: "",
    duration: 2000,
    toolCallCount: 0,
    tokenCount: 0,
  });

function fixture() {
  let memoryEvents: SessionEvent[] = [title];
  let messages = [user];
  let sourceEventSeq = 1;
  let readCount = 0;
  let onRead: (() => Promise<void>) | undefined;
  const wires: RoutedTopicWireFrame[] = [];
  const errors: string[] = [];
  const gateway = new ConversationV4Gateway({
    sessionExists: (id) => id === parent,
    emitWireFrame: (wire) => wires.push(wire),
    executeCommand: async () => assert.fail("read-only recovery must not execute"),
    resumePersistedSession: async () => assert.fail("read-only recovery must not resume"),
    onError: (scope) => errors.push(scope),
    loadPersistedEvents: async () => {
      readCount++;
      const merged = mergeColdConversationEvents({
        sessionId: child,
        memoryEvents,
        messages,
        target: null,
      });
      const result = {
        events: merged.events,
        synthesized: merged.usedDurableTranscript,
        sourceEventSeq,
      };
      await onRead?.();
      return result;
    },
  });
  return {
    gateway,
    wires,
    errors,
    reads: () => readCount,
    readHook: (hook: (() => Promise<void>) | undefined) => {
      onRead = hook;
    },
    ingest: (event: SessionEvent) => gateway.ingestDetachedLiveSession(child, event, parent),
    readSource: (seq: number, events: SessionEvent[], completed = false) => {
      sourceEventSeq = seq;
      memoryEvents = events;
      messages = completed ? [user, assistant] : [user];
    },
  };
}

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  const subParams = { topic, connectionId: "observer", clientMode };
  test(`${clientMode}: an incomplete history read preserves the original active child transcript`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribe(subParams);
    assert.equal(initial.initialFrame?.payload.kind, "snapshot");
    assert.equal(initial.initialFrame.payload.snapshot.control.phase, "running");
    f.ingest(stream(3));
    f.ingest(
      fact(4, "tool_call_scheduled", {
        toolCallId: "read-fixture",
        toolName: "Read",
        input: { path: "fixture.ts" },
      }),
    );
    const live = f.gateway.flushNow(initial.ack.subscriptionId);
    assert.ok(JSON.stringify(live).includes("fixture thought"));
    assert.ok(JSON.stringify(live).includes("read-fixture"));
    assert.equal(f.errors.length, 0);
  });

  test(`${clientMode}: terminal during a failed live repair rebuilds the original subscription`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribeReserved(subParams);
    const readStarted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.readHook(async () => {
      readStarted.resolve();
      await release.promise;
      throw new Error("live read failed");
    });
    f.ingest(stream(3));
    await setImmediate();
    assert.equal(f.reads(), 2, "first dropped delta starts one read");
    await readStarted.promise;
    f.ingest(stream(4, " more"));
    assert.equal(f.reads(), 2, "stream chunks share the same repair");
    f.readSource(5, [], true);
    f.ingest(terminal(5));
    f.readHook(undefined);
    release.resolve();
    await setImmediate();
    assert.equal(f.reads(), 3, "terminal retries against the completed transcript");
    const flow = (state: "saturated" | "drained") =>
      f.gateway.setConnectionFlowState({ connectionId: subParams.connectionId, state });
    flow("saturated");
    flow("drained");
    assert.equal(f.wires.length, 0, "the original ACK still gates delivery after rebuilding");
    assert.equal(initial.commit(), true);
    flow("saturated");
    flow("drained");
    const recovered = f.wires.at(-1);
    assert.equal(recovered?.kind, "complete");
    assert.equal(recovered.frame.payload.kind, "snapshot");
    assert.equal(recovered.deliveryKind, "online");
    assert.equal(recovered.subscriptionId, initial.ack.subscriptionId);
    assert.ok(JSON.stringify(recovered.frame).includes("fixture thought"));
    assert.equal(f.errors.filter((scope) => scope === "v4.assistantConservation").length, 1);
  });

  test(`${clientMode}: live repair publishes a running snapshot with the buffered tail`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribe(subParams);
    const startedRead = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    f.readHook(async () => {
      startedRead.resolve();
      await releaseRead.promise;
    });
    f.readSource(3, [title, started, stream(3)]);
    f.ingest(stream(3));
    await startedRead.promise;
    f.ingest(stream(4, " and buffered thought"));
    releaseRead.resolve();
    await setImmediate();
    assert.equal(f.reads(), 2);
    f.gateway.setConnectionFlowState({ connectionId: subParams.connectionId, state: "saturated" });
    f.gateway.setConnectionFlowState({ connectionId: subParams.connectionId, state: "drained" });
    const repaired = f.wires.at(-1);
    assert.equal(repaired?.kind, "complete");
    assert.equal(repaired.frame.payload.kind, "snapshot");
    assert.ok("control" in repaired.frame.payload.snapshot);
    assert.equal(repaired.frame.payload.snapshot.control.phase, "running");
    assert.equal(repaired.subscriptionId, initial.ack.subscriptionId);
    assert.match(JSON.stringify(repaired.frame), /fixture thought and buffered thought/);
    f.ingest(terminal(5));
    await setImmediate();
    assert.equal(f.reads(), 2, "a repaired turn needs no terminal read");
  });

  test(`${clientMode}: explicit resync rehydrates dirty child and reserves recovery after ownership check`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribe(subParams);
    const request = {
      topic,
      connectionId: subParams.connectionId,
      subscriptionId: initial.ack.subscriptionId,
      base: null,
      forceSnapshot: true,
    };
    f.ingest(stream(3));
    await setImmediate();
    assert.equal(f.reads(), 2);
    await assert.rejects(
      async () => f.gateway.resyncReserved({ ...request, connectionId: "foreign" }),
      /notOwned/,
    );
    assert.equal(f.reads(), 2, "foreign attachment cannot initiate repair");
    f.readSource(3, [title, started]);
    await assert.rejects(f.gateway.resyncReserved(request), /incompleteProjection/);
    f.readSource(3, [title, started, stream(3)]);
    const recovery = await f.gateway.resyncReserved({
      ...request,
      forceSnapshot: false,
      base: { seq: 3, logEpoch: initial.ack.logEpoch },
    });
    assert.equal(recovery.ack.subscriptionId, request.subscriptionId);
    assert.notEqual(recovery.ack.logEpoch, initial.ack.logEpoch);
    assert.ok(recovery.initialWires.every((wire) => wire.deliveryKind === "recovery"));
    assert.ok(JSON.stringify(recovery.initialFrame).includes("fixture thought"));
    f.gateway.setConnectionFlowState({ connectionId: request.connectionId, state: "saturated" });
    f.gateway.setConnectionFlowState({ connectionId: request.connectionId, state: "drained" });
    assert.deepEqual(f.wires, [], "recovery wires stay reserved until ACK");
    assert.equal(recovery.commit(), true);
    f.ingest(stream(4, " continues"));
    assert.ok(JSON.stringify(f.gateway.flushNow(request.subscriptionId)).includes(" continues"));
  });

  test(`${clientMode}: resync shares an in-flight live read and rechecks ownership after it`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribe(subParams);
    const release = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    f.readHook(() => {
      readStarted.resolve();
      return release.promise;
    });
    f.readSource(3, [title, started, stream(3)]);
    f.ingest(stream(3));
    await readStarted.promise;
    const request = {
      topic,
      connectionId: subParams.connectionId,
      subscriptionId: initial.ack.subscriptionId,
    };
    const recovery = f.gateway.resyncReserved({ ...request, base: null });
    f.gateway.unsubscribe(request);
    release.resolve();
    await assert.rejects(recovery, /notOwned/);
    assert.equal(f.reads(), 2);
    assert.deepEqual(f.wires, []);
    const reopened = await f.gateway.subscribe(subParams);
    assert.ok(JSON.stringify(reopened.initialFrame).includes("fixture thought"));
  });
}
