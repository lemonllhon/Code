import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { MessageWithParts, SessionEvent } from "@lcode/contracts";
import {
  applyConversationDeltas,
  conversationTopicFrameSchema,
  PROTOCOL_V4_LIMITS,
  type RoutedTopicWireFrame,
} from "@lcode/shared/lcode-protocol-v4";
import { mergeColdConversationEvents } from "./cold-event-merge.js";
import type { V4GatewayHost } from "./v4-gateway-contract.js";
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
const liveText = (sequenceNumber: number, delta: string) =>
  fact(sequenceNumber, "model_streaming", {
    kind: "text_delta",
    delta,
    done: false,
    assistantMessageId: "assistant",
  });
const modelComplete = (sequenceNumber: number, querySource: string) =>
  fact(sequenceNumber, "model_complete", { querySource, content: "", usage: {}, toolCallCount: 1 });
const terminal = (sequenceNumber: number) =>
  fact(sequenceNumber, "turn_complete", {
    resultType: "success",
    response: "",
    duration: 2000,
    toolCallCount: 0,
    tokenCount: 0,
  });

function fixture(detached = true, loadSettledEventRange?: V4GatewayHost["loadSettledEventRange"]) {
  let memoryEvents: SessionEvent[] = [title];
  let messages = [user];
  let sourceEventSeq = 1;
  let readCount = 0;
  let onRead: (() => Promise<void>) | undefined;
  const wires: RoutedTopicWireFrame[] = [];
  const errors: string[] = [];
  const repairs: Parameters<NonNullable<V4GatewayHost["onContentRepairResult"]>>[0][] = [];
  const gateway = new ConversationV4Gateway({
    sessionExists: (id) => id === parent || (!detached && id === child),
    emitWireFrame: (wire) => wires.push(wire),
    executeCommand: async () => assert.fail("read-only recovery must not execute"),
    resumePersistedSession: async () => assert.fail("read-only recovery must not resume"),
    onError: (scope) => errors.push(scope),
    onContentRepairResult: (result) => repairs.push(result),
    ...(loadSettledEventRange ? { loadSettledEventRange } : {}),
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
    repairs,
    reads: () => readCount,
    readHook: (hook: (() => Promise<void>) | undefined) => {
      onRead = hook;
    },
    ingest: (event: SessionEvent) =>
      detached
        ? gateway.ingestDetachedLiveSession(child, event, parent)
        : gateway.ingest(child, event),
    readSource: (
      seq: number,
      events: SessionEvent[],
      completed = false,
      transcript?: MessageWithParts[],
    ) => {
      sourceEventSeq = seq;
      memoryEvents = events;
      messages = transcript ?? (completed ? [user, assistant] : [user]);
    },
  };
}

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  const params = { topic, connectionId: "observer", clientMode };
  test(`${clientMode}: live and transcript-only failed Agent expose the same parent-linked reason`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    const failed = fact(3, "subagent_stopped", {
      agentId: "agent",
      childSessionId: "subagent_agent",
      parentToolCallId: "call-agent",
      agentType: "Explore",
      status: "failed",
      summaryText: "network_error",
    });
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    const subscription = await f.gateway.subscribe(params);
    if (clientMode === "web-remote-replayable") {
      f.gateway.unsubscribe({
        topic,
        connectionId: params.connectionId,
        subscriptionId: subscription.ack.subscriptionId,
      });
    }
    f.ingest(failed);
    if (clientMode === "web-remote-replayable") await f.gateway.subscribe(params);
    const cold = fixture();
    t.after(() => cold.gateway.dispose());
    cold.ingest(title);
    cold.readSource(3, [title], false, [
      user,
      {
        ...assistant,
        parts: [
          {
            id: "part",
            type: "tool",
            tool: "Agent",
            callID: "call-agent",
            state: {
              status: "error",
              error: "private upstream response",
              input: { description: "private description" },
              metadata: { failureReason: "network_error" },
              time: { start: 2, end: 3 },
            },
          },
        ],
      } as unknown as MessageWithParts,
    ]);
    await cold.gateway.subscribe(params);
    for (const source of [f, cold]) {
      const { rows } = await source.gateway.rowsRange({ sessionId: child, limit: 100, clientMode });
      const row = rows.find((item) => item.kind === "subagent");
      assert.ok(row?.kind === "subagent");
      assert.deepEqual(
        [row.parentToolCallId, row.status, row.summaryText],
        ["call-agent", "failed", "network_error"],
      );
    }
  });

  test(`${clientMode}: a detached background Agent failure supersedes its successful launch receipt on cold read`, async (t) => {
    const cold = fixture();
    t.after(() => cold.gateway.dispose());
    cold.ingest(title);
    const failed = fact(4, "subagent_stopped", {
      agentId: "bg",
      childSessionId: "subagent_bg",
      background: true,
      parentToolCallId: "launch",
      status: "failed",
      summaryText: "rate_limited",
    });
    cold.readSource(4, [title, started, terminal(3), failed], false, [
      user,
      {
        ...assistant,
        parts: [
          {
            id: "launch-part",
            type: "tool",
            tool: "Agent",
            callID: "launch",
            state: {
              status: "completed",
              input: {},
              output: "agentId: bg",
              time: { start: 2, end: 3 },
            },
          },
        ],
      } as unknown as MessageWithParts,
    ]);
    await cold.gateway.subscribe(params);
    const { rows } = await cold.gateway.rowsRange({ sessionId: child, limit: 100, clientMode });
    const children = rows.filter((row) => row.kind === "subagent");
    assert.deepEqual(
      children.map((row) => [
        row.parentToolCallId,
        row.childSessionId,
        row.status,
        row.summaryText,
      ]),
      [["launch", "subagent_bg", "failed", "rate_limited"]],
    );
  });

  test(`${clientMode}: actual tool starts retry a missing raw event once at the same cursor`, async (t) => {
    let rangeReads = 0;
    let readable = false;
    const missed = liveText(3, "visible before finishing");
    const f = fixture(true, async () => {
      rangeReads++;
      return readable ? [{ event: missed, discarded: false }] : [];
    });
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    await f.gateway.subscribe(params);
    const tool = { toolCallId: "fixture", toolName: "Read", input: {} };
    f.ingest(fact(4, "tool_call_scheduled", tool));
    await setImmediate();
    assert.equal(rangeReads, 1);
    readable = true;
    f.ingest(fact(5, "tool_call_started", { ...tool, startedAt: 5000 }));
    f.ingest(fact(6, "tool_call_started", { ...tool, toolCallId: "parallel", startedAt: 6000 }));
    await setImmediate();
    const result = await f.gateway.rowsRange({ sessionId: child, limit: 100, clientMode });
    assert.equal(rangeReads, 2);
    assert.match(JSON.stringify(result), /visible before finishing/);
    assert.match(JSON.stringify(result), /"status":"running"/);
  });

  test(`${clientMode}: reconstruction preserves the oldest buffered event beyond the raw tail limit`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    await f.gateway.subscribe(params);
    const size = PROTOCOL_V4_LIMITS.eventRetentionPerSession + 1;
    for (let i = 0; i < size; i++) f.ingest(liveText(i + 4, i === 0 ? " first buffered " : "x"));
    await f.gateway.refreshPersistedSessionView(child);
    f.ingest(liveText(3, "gap"));
    const rows = await f.gateway.rowsRange({ sessionId: child, limit: 100, clientMode });
    assert.match(JSON.stringify(rows), /gap first buffered x/);
  });

  test(`${clientMode}: a recovered terminal registers the same detached cleanup as a live terminal`, async (t) => {
    const missed = terminal(3);
    const f = fixture(true, async () => [{ event: missed, discarded: false }]);
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    const sub = await f.gateway.subscribe(params);
    f.ingest(fact(4, "session_title_updated", { title: child }));
    await f.gateway.waitForProjectionEventCommit(child, String(missed.id), {
      signal: AbortSignal.timeout(2000),
    });
    assert.equal(f.gateway.pruneDetachedChildPublishers(Date.now() + 1000, 0), 0);
    f.gateway.unsubscribe({
      topic,
      connectionId: params.connectionId,
      subscriptionId: sub.ack.subscriptionId,
    });
    assert.equal(f.gateway.pruneDetachedChildPublishers(Date.now() + 1000, 0), 1);
  });

  test(`${clientMode}: a refreshed view retries an inherited gap without new notifications`, async (t) => {
    let reads = 0;
    const missed = liveText(3, "ready after refresh");
    const f = fixture(true, async () =>
      ++reads === 1 ? [] : [{ event: missed, discarded: false }],
    );
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    await f.gateway.subscribe(params);
    const later = liveText(4, " and tail");
    f.ingest(later);
    await setImmediate();
    assert.equal(reads, 1);
    await f.gateway.refreshPersistedSessionView(child);
    await f.gateway.waitForProjectionEventCommit(child, String(later.id), {
      signal: AbortSignal.timeout(2000),
    });
    const rows = await f.gateway.rowsRange({ sessionId: child, limit: 100, clientMode });
    assert.equal(reads, 2);
    assert.match(JSON.stringify(rows), /ready after refresh and tail/);
  });

  test(`${clientMode}: an old terminal cannot make an unobserved active child reclaimable`, (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.ingest(terminal(3));
    const nextTurn = "next-turn" as SessionEvent["turnId"];
    f.ingest({
      ...fact(4, "turn_started", { turnNumber: 2, input: "next", messageId: "user-two" }),
      turnId: nextTurn,
    });
    f.ingest(terminal(5));
    assert.equal(f.gateway.pruneDetachedChildPublishers(Date.now() + 1000, 0), 0);
    f.ingest({ ...terminal(6), turnId: nextTurn });
    assert.equal(f.gateway.pruneDetachedChildPublishers(Date.now() + 1000, 0), 1);
  });

  test(`${clientMode}: a missing raw notification recovers within the original running subscription`, async (t) => {
    const missing = liveText(3, "before");
    let rangeReads = 0;
    const f = fixture(clientMode === "web-remote-replayable", async (id, after, through) => {
      rangeReads++;
      assert.deepEqual([id, after, through], [child, 2, 3]);
      return [{ event: missing, discarded: false }];
    });
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    const sub = await f.gateway.subscribe(params);
    f.gateway.setConnectionFlowState({ connectionId: params.connectionId, state: "saturated" });
    f.ingest(liveText(4, " after"));
    await setImmediate();
    f.gateway.setConnectionFlowState({ connectionId: params.connectionId, state: "drained" });
    const wire = f.wires.at(-1);
    assert.equal(wire?.kind, "complete");
    const frame = conversationTopicFrameSchema.parse(wire.frame);
    assert.equal(frame?.subscriptionId, sub.ack.subscriptionId);
    assert.equal(frame.payload.kind, "deltas");
    assert.equal(sub.initialFrame?.payload.kind, "snapshot");
    const snapshot = applyConversationDeltas(
      sub.initialFrame.payload.snapshot,
      frame.payload.deltas,
    );
    assert.equal(snapshot.control.phase, "running");
    assert.deepEqual(
      snapshot.rows.window.flatMap((row) => (row.kind === "assistantText" ? [row.text] : [])),
      ["before after"],
    );
    assert.equal(f.reads(), 1);
    assert.equal(rangeReads, 1);
    f.ingest(missing);
    assert.equal(f.gateway.flushNow(sub.ack.subscriptionId), null);
  });

  test(`${clientMode}: a blocked gap requires a resolved source and owned resync`, async (t) => {
    let resolved = false;
    let rangeReads = 0;
    const ignored = liveText(3, "discarded output");
    const f = fixture(true, async () => {
      rangeReads++;
      return resolved ? [{ event: ignored, discarded: true }] : [];
    });
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    const sub = await f.gateway.subscribe(params);
    f.ingest(liveText(4, "accepted output"));
    await setImmediate();
    assert.equal(f.gateway.flushNow(sub.ack.subscriptionId), null);
    const request = {
      topic,
      connectionId: params.connectionId,
      subscriptionId: sub.ack.subscriptionId,
      base: null,
      forceSnapshot: true,
    };
    await assert.rejects(
      f.gateway.resyncReserved({ ...request, connectionId: "foreign" }),
      /notOwned/,
    );
    assert.equal(rangeReads, 1);
    await assert.rejects(f.gateway.resyncReserved(request), /incompleteProjection/);
    resolved = true;
    const recovered = await f.gateway.resyncReserved(request);
    assert.match(JSON.stringify(recovered.initialFrame), /accepted output/);
    assert.doesNotMatch(JSON.stringify(recovered.initialFrame), /discarded output/);
    assert.equal(recovered.ack.logEpoch, sub.ack.logEpoch);
    assert.equal(rangeReads, 3);
  });

  test(`${clientMode}: a step queued behind an in-flight gap read triggers one follow-up`, async (t) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const missing = liveText(3, "gap recovered");
    let rangeReads = 0;
    const f = fixture(true, async () => {
      if (++rangeReads === 1) {
        entered.resolve();
        await release.promise;
        return [];
      }
      return [{ event: missing, discarded: false }];
    });
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(started);
    f.readSource(2, [title, started]);
    const sub = await f.gateway.subscribe(params);
    const step = modelComplete(5, "subagent");
    f.ingest(liveText(4, " and tail"));
    await entered.promise;
    f.ingest(step);
    f.ingest(step);
    assert.equal(rangeReads, 1);
    const applied = f.gateway.waitForProjectionEventCommit(child, String(step.id));
    release.resolve();
    await applied;
    assert.equal(rangeReads, 2);
    const snapshot = await f.gateway.resyncReserved({
      topic,
      connectionId: params.connectionId,
      subscriptionId: sub.ack.subscriptionId,
      base: null,
      forceSnapshot: true,
    });
    assert.match(JSON.stringify(snapshot.initialFrame), /gap recovered and tail/);
    assert.equal(snapshot.ack.logEpoch, sub.ack.logEpoch);
  });

  test(`${clientMode}: tool-only output repairs without an assistant text delta`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const sub = await f.gateway.subscribe(params);
    const scheduled = fact(3, "tool_call_scheduled", {
      toolCallId: "fixture-tool",
      toolName: "Read",
      input: {},
    });
    const playing = fact(4, "tool_call_started", {
      toolCallId: "fixture-tool",
      toolName: "Read",
      input: {},
      startedAt: 4000,
    });
    f.readSource(4, [title, started, scheduled, playing]);
    f.ingest(scheduled);
    f.ingest(playing);
    await setImmediate();
    const frame = f.gateway.flushNow(sub.ack.subscriptionId);
    assert.equal(frame?.payload.kind, "snapshot");
    assert.equal(frame.payload.snapshot.control.phase, "running");
    const tools = frame.payload.snapshot.rows.window.filter((row) => row.kind === "toolCall");
    assert.deepEqual(
      tools.map((row) => [row.toolCallId, row.status]),
      [["fixture-tool", "running"]],
    );
    assert.equal(f.reads(), 2);
  });

  test(`${clientMode}: a second model step recovers after an incomplete earlier read`, async (t) => {
    const f = fixture(false);
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const sub = await f.gateway.subscribe(params);
    const first = liveText(3, "fixture output");
    const firstStep = modelComplete(4, "main_turn");
    f.ingest(first);
    await setImmediate();
    f.ingest(firstStep);
    await setImmediate();
    assert.equal(f.reads(), 3);
    const secondStep = modelComplete(5, "main_turn");
    f.readSource(5, [title, started, first, firstStep, secondStep]);
    f.ingest(secondStep);
    await setImmediate();
    assert.equal(f.reads(), 4);
    const frame = f.gateway.flushNow(sub.ack.subscriptionId);
    assert.equal(frame?.payload.kind, "snapshot");
    assert.equal(frame.payload.snapshot.control.phase, "running");
    assert.match(JSON.stringify(frame), /fixture output/);
  });

  for (const detached of [false, true]) {
    test(`${clientMode}: ${detached ? "child" : "ordinary session"} repairs incomplete live output before turn completion`, async (t) => {
      const f = fixture(detached);
      t.after(() => f.gateway.dispose());
      f.ingest(title);
      f.ingest(fact(2, "session_title_updated", { title: child }));
      f.readSource(2, [title]);
      const initial = await f.gateway.subscribe({ topic, connectionId: "observer", clientMode });
      f.ingest(liveText(3, "fixture output"));
      await setImmediate();
      assert.equal(f.reads(), 2, "first missing stream fact triggers a single read");
      assert.equal(f.repairs.length, 1);
      assert.equal(f.repairs[0]?.outcome, "incomplete");
      assert.equal(f.repairs[0]?.trigger, "first-drop");
      assert.equal(f.repairs[0]?.droppedBefore, 1);
      assert.equal(f.repairs[0]?.droppedAfter, 1);
      f.ingest(liveText(4, " more"));
      assert.equal(f.reads(), 2, "raw chunks do not trigger more reads");
      const unrelated = modelComplete(5, "session_title");
      f.ingest(unrelated);
      const complete = modelComplete(6, detached ? "subagent" : "main_turn");
      f.readSource(6, [
        title,
        started,
        liveText(3, "fixture output"),
        liveText(4, " more"),
        unrelated,
        complete,
      ]);
      f.ingest(complete);
      await setImmediate();
      assert.equal(f.reads(), 3);
      assert.deepEqual(
        f.repairs.map(({ trigger, outcome }) => [trigger, outcome]),
        [
          ["first-drop", "incomplete"],
          ["model-step", "restored"],
        ],
      );
      assert.equal(f.repairs[1]?.sessionId, child);
      assert.equal(f.repairs[1]?.turnId, String(complete.turnId));
      assert.equal(f.repairs[1]?.traceId, String(complete.traceId));
      assert.equal(f.repairs[1]?.droppedBefore, 2);
      assert.equal(f.repairs[1]?.droppedAfter, 0);
      const frame = f.gateway.flushNow(initial.ack.subscriptionId);
      assert.equal(frame?.payload.kind, "snapshot");
      assert.equal(frame.payload.snapshot.control.phase, "running");
      assert.notEqual(frame.payload.snapshot.logEpoch, initial.ack.logEpoch);
      const response = frame.payload.snapshot.rows.window.filter(
        (row) => row.kind === "assistantText",
      );
      assert.deepEqual(
        response.map((row) => row.text),
        ["fixture output more"],
      );
      f.ingest(liveText(7, " continues"));
      assert.match(JSON.stringify(f.gateway.flushNow(initial.ack.subscriptionId)), / continues/);
    });
  }

  test(`${clientMode}: three parallel child sessions recover independently`, async (t) => {
    const childIds = ["child-a", "child-b", "child-c"];
    const sources = new Map<string, SessionEvent[]>();
    const reads = new Map<string, number>();
    const gateway = new ConversationV4Gateway({
      sessionExists: (id) => id === parent,
      emitWireFrame: () => {},
      executeCommand: async () => assert.fail("observation must not execute"),
      resumePersistedSession: async () => assert.fail("observation must not resume"),
      loadPersistedEvents: async (id) => {
        reads.set(id, (reads.get(id) ?? 0) + 1);
        const events = sources.get(id) ?? [];
        return { events, synthesized: false, sourceEventSeq: events.at(-1)?.sequenceNumber ?? 0 };
      },
    });
    t.after(() => gateway.dispose());
    const forChild = (id: string, event: SessionEvent) => ({
      ...event,
      sessionId: id as SessionEvent["sessionId"],
    });
    const emit = (id: string, event: SessionEvent) =>
      gateway.ingestDetachedLiveSession(id, forChild(id, event), parent);
    const subscriptions = await Promise.all(
      childIds.map(async (id) => {
        const second = fact(2, "session_title_updated", { title: id });
        sources.set(
          id,
          [title, second].map((event) => forChild(id, event)),
        );
        emit(id, title);
        emit(id, second);
        return (
          await gateway.subscribe({
            topic: `conversation/${id}`,
            connectionId: "observer",
            clientMode,
          })
        ).ack.subscriptionId;
      }),
    );
    const complete = modelComplete(5, "subagent");
    for (const id of childIds) emit(id, liveText(3, id));
    await setImmediate();
    assert.deepEqual(
      childIds.map((id) => reads.get(id)),
      [2, 2, 2],
    );
    for (const id of childIds) {
      // 前两个子会话的历史已可读，第三个仍缺开轮。三者可复用相同原始事件 ID。
      const step =
        id === "child-c"
          ? [title, fact(2, "session_title_updated", { title: id })]
          : [title, started];
      sources.set(
        id,
        [...step, liveText(3, id), liveText(4, " output"), complete].map((event) =>
          forChild(id, event),
        ),
      );
      emit(id, liveText(4, " output"));
      emit(id, complete);
    }
    await setImmediate();
    assert.deepEqual(
      childIds.map((id) => reads.get(id)),
      [3, 3, 3],
    );
    for (const [index, id] of childIds.entries()) {
      const frame = gateway.flushNow(subscriptions[index]!);
      if (id === "child-c") {
        assert.doesNotMatch(JSON.stringify(frame ?? null), /child-[abc] output/);
        continue;
      }
      assert.equal(frame?.payload.kind, "snapshot");
      assert.equal(frame.payload.snapshot.control.phase, "running");
      const output = frame.payload.snapshot.rows.window.filter(
        (row) => row.kind === "assistantText",
      );
      assert.deepEqual(
        output.map((row) => row.text),
        [`${id} output`],
      );
    }
  });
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
    assert.deepEqual(
      f.repairs.map(({ trigger, outcome }) => [trigger, outcome]),
      [
        ["first-drop", "failed"],
        ["terminal", "restored"],
      ],
    );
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

  test(`${clientMode}: batch hydration with executionShell on TurnStarted keeps phase running and delivers live stream and tools`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    const startedWithShell = fact(2, "turn_started", {
      turnNumber: 1,
      input: "Read the fixture",
      messageId: "user",
      inputSource: "subagent",
      executionShell: {
        name: "Git Bash",
        path: "C:/Program Files/Git/bin/bash.exe",
        dialect: "git-bash",
        source: "auto-detected",
      },
    });
    f.ingest(title);
    f.ingest(startedWithShell);
    f.readSource(2, [title, startedWithShell]);
    const initial = await f.gateway.subscribe(subParams);
    assert.equal(initial.initialFrame?.payload.kind, "snapshot");
    assert.equal(initial.initialFrame.payload.snapshot.control.phase, "running");
    assert.equal(initial.initialFrame.payload.snapshot.config.executionShell?.name, "Git Bash");
    f.ingest(stream(3, "live subagent reasoning"));
    f.ingest(
      fact(4, "tool_call_scheduled", {
        toolCallId: "read-1",
        toolName: "Read",
        input: { file_path: "fixture.ts" },
      }),
    );
    f.ingest(
      fact(5, "tool_call_result", {
        toolCallId: "read-1",
        result: { success: true, content: "fixture contents" },
        duration: 5,
      }),
    );
    const liveFrame = f.gateway.flushNow(initial.ack.subscriptionId);
    assert.match(JSON.stringify(liveFrame), /live subagent reasoning/);
    assert.match(JSON.stringify(liveFrame), /fixture contents/);
    assert.equal(f.errors.length, 0);
  });

  test(`${clientMode}: read-only plans query during incomplete content repair does not trigger logEpoch snapshot loop`, async (t) => {
    const f = fixture();
    t.after(() => f.gateway.dispose());
    f.ingest(title);
    f.ingest(fact(2, "session_title_updated", { title: child }));
    f.readSource(2, [title]);
    const initial = await f.gateway.subscribe(subParams);
    f.ingest(liveText(3, "dropped before turn_started"));
    await setImmediate();
    // 排空首条被拒事件自身的空 delta 序号推进帧，验证后续只读 plans 不会再产出替换 snapshot。
    const prePlansFlush = f.gateway.flushNow(initial.ack.subscriptionId);
    assert.notEqual(prePlansFlush?.payload.kind, "snapshot");
    const readsAfterFirstDrop = f.reads();
    assert.equal(readsAfterFirstDrop, 2);
    assert.equal(f.repairs.at(-1)?.outcome, "incomplete");

    for (let i = 0; i < 5; i++) {
      const plansResult = await f.gateway.plans({ sessionId: child });
      assert.equal(plansResult.atLogEpoch, initial.ack.logEpoch);
    }
    assert.equal(f.reads(), readsAfterFirstDrop, "read-only plans must not rehydrate in a loop");
    assert.equal(f.gateway.flushNow(initial.ack.subscriptionId), null);
  });
}
