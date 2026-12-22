import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import {
  applyConversationDeltas,
  conversationTopicFrameSchema,
  encodeTopicWireFrames,
  measureTopicNotificationEnvelopeBytes,
  TopicWireFrameAssembler,
  type ConversationTopicFrame,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import type { TopicFrameReservation } from "./topic-frame-reservation.js";
import { ProductProjection } from "./product-projection.js";

test("L01: ProductProjection derives preparing -> waitingForModel -> cleared -> compacting -> cleared and isolates auxiliary events", () => {
  const projection = new ProductProjection("sess-activity", "epoch-1");
  projection.seedUsage({
    contextWindow: { usedTokens: 188_500, maxTokens: 960_000, autoCompactThresholdTokens: 192_000 },
  });

  let seq = 0;
  let ts = 1_000;
  const send = (
    type: SessionEvent["type"],
    payload: unknown,
    opts?: { sessionId?: string; turnId?: string },
  ) => {
    ts += 1_000;
    const event = {
      id: `evt-${++seq}`,
      sessionId: opts?.sessionId ?? "sess-activity",
      traceId: "trace-1",
      turnId: opts?.turnId ?? "turn-1",
      timestamp: new Date(ts),
      sequenceNumber: seq,
      type,
      payload,
    } as SessionEvent;
    const deltas = projection.applyEvent(event);
    return { event, deltas, snapshot: projection.getSnapshot() };
  };

  // TurnStarted -> preparing
  const started = send(SessionEventType.TurnStarted, {
    turnNumber: 1,
    input: "inspect files",
    messageId: "msg-user-1",
  });
  assert.deepEqual(started.snapshot.control.activity, {
    phase: "preparing",
    startedAt: started.event.timestamp.getTime(),
  });

  // Auxiliary querySource or other session must not overwrite activity
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-title",
    querySource: "session_title",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "preparing");

  send(
    SessionEventType.ModelNetworkStatus,
    {
      type: "model_request_started",
      attempt: 1,
      requestId: "req-foreign",
      querySource: "main_turn",
    },
    { sessionId: "other-session" },
  );
  assert.equal(projection.getSnapshot().control.activity?.phase, "preparing");

  // Main turn model_request_started -> waitingForModel with inputTokens
  const reqStarted = send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-1",
    querySource: "main_turn",
  });
  assert.deepEqual(reqStarted.snapshot.control.activity, {
    phase: "waitingForModel",
    startedAt: reqStarted.event.timestamp.getTime(),
    inputTokens: 188_500,
  });

  // First streaming chunk clears waitingForModel
  const streamed = send(SessionEventType.ModelStreaming, {
    kind: "text_delta",
    delta: "Working on it",
    done: false,
    assistantMessageId: "msg-asst-1",
  });
  assert.equal("activity" in streamed.snapshot.control, false);

  // Next model step sets waitingForModel, then ToolCallScheduled clears it
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-2",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.ToolCallScheduled, {
    toolCallId: "call-1",
    toolName: "Read",
    input: { file_path: "src/app.ts" },
  });
  assert.equal("activity" in projection.getSnapshot().control, false);

  // CompactStarted sets compacting with preCompactTokenCount and cannot be clobbered by model_request_started
  const compactStarted = send(SessionEventType.CompactStarted, {
    operationId: "cmp-1",
    trigger: "auto",
    status: "started",
    preCompactTokenCount: 188_500,
  });
  assert.deepEqual(compactStarted.snapshot.control.activity, {
    phase: "compacting",
    startedAt: compactStarted.event.timestamp.getTime(),
    inputTokens: 188_500,
  });
  // Retrying on the same operationId keeps original startedAt for continuous elapsed timing
  const compactRetrying = send(SessionEventType.CompactStarted, {
    operationId: "cmp-1",
    trigger: "auto",
    status: "retrying",
    attempt: 2,
    maxAttempts: 3,
    preCompactTokenCount: 188_500,
  });
  assert.deepEqual(compactRetrying.snapshot.control.activity, {
    phase: "compacting",
    startedAt: compactStarted.event.timestamp.getTime(),
    inputTokens: 188_500,
  });
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-during-compact",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "compacting");

  // CompactCompleted clears compacting activity
  send(SessionEventType.CompactCompleted, {
    operationId: "cmp-1",
    trigger: "auto",
    status: "completed",
    preCompactTokenCount: 188_500,
    postCompactTokenCount: 32_000,
  });
  assert.equal("activity" in projection.getSnapshot().control, false);

  // Waiting followed by TurnComplete clears activity cleanly
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-3",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.TurnComplete, {
    resultType: "success",
    duration: 5000,
  });
  assert.equal("activity" in projection.getSnapshot().control, false);
});

function transmit(reservation: TopicFrameReservation<ConversationTopicFrame>) {
  const assembler = new TopicWireFrameAssembler(conversationTopicFrameSchema);
  const frames = encodeTopicWireFrames(reservation.frame, {
    ...reservation,
    topic: reservation.frame.topic,
    subscriptionId: reservation.frame.subscriptionId,
    measurePhysicalFrameBytes: (wire) => measureTopicNotificationEnvelopeBytes(wire).maxBytes,
  }).flatMap((wire) => assembler.accept(wire, 100));
  assert.equal(frames.length, 1);
  assert.equal(reservation.commit(), true);
  const complete = frames[0];
  assert.ok(complete?.kind === "complete");
  return complete.frame;
}

for (const deliveryProfile of ["continuous", "replayable"] as const) {
  test(`L01: control.activity stays consistent across live deltas and cold snapshot for ${deliveryProfile}`, () => {
    const publisher = new ConversationTopicPublisher("sess-parity", "epoch-parity");
    const subscribed = publisher.subscribeReserved({
      connectionId: "client-live",
      deliveryProfile,
    });
    assert.ok(subscribed.reservation);
    const initial = transmit(subscribed.reservation);
    assert.equal(initial.payload.kind, "snapshot");

    let seq = 0;
    const emit = (type: SessionEvent["type"], payload: unknown) => {
      publisher.ingest({
        id: `evt-${++seq}`,
        sessionId: "sess-parity",
        traceId: "trace-parity",
        turnId: "turn-parity",
        timestamp: new Date(5_000 + seq * 1_000),
        sequenceNumber: seq,
        type,
        payload,
      } as SessionEvent);
    };

    emit(SessionEventType.TurnStarted, {
      turnNumber: 1,
      input: "check build",
      messageId: "u1",
    });
    emit(SessionEventType.ModelNetworkStatus, {
      type: "model_request_started",
      attempt: 1,
      requestId: "r1",
      querySource: "main_turn",
    });

    const work = { changedFiles: 2, additions: 4, deletions: 1, memoryMatches: 1 };
    emit(SessionEventType.ModelWaitPrepared, { requestId: "r1", work });
    emit(SessionEventType.ModelStreaming, {
      kind: "text_start",
      delta: "",
      done: false,
      assistantMessageId: "a1",
    });
    const online = publisher.reserveFlush(subscribed.ack.subscriptionId);
    assert.ok(online);
    const deltaFrame = transmit(online);
    assert.equal(deltaFrame.payload.kind, "deltas");
    const reconstructed = applyConversationDeltas(
      initial.payload.snapshot,
      deltaFrame.payload.deltas,
    );

    const recovery = publisher.resyncReserved(subscribed.ack.subscriptionId, {
      base: null,
      forceSnapshot: true,
    });
    assert.ok(recovery?.reservation);
    const resyncFrame = transmit(recovery.reservation);
    assert.equal(resyncFrame.payload.kind, "snapshot");

    assert.deepEqual(reconstructed.control.activity, resyncFrame.payload.snapshot.control.activity);
    assert.equal(resyncFrame.payload.snapshot.control.activity?.phase, "waitingForModel");
    assert.deepEqual(reconstructed.control.activity?.waitWork, work);
    assert.equal(reconstructed.control.activity?.waitStage, "streaming");
    assert.equal(reconstructed.control.activity?.startedAt, 7000);

    emit(SessionEventType.CompactStarted, {
      operationId: "cmp-parity",
      trigger: "auto",
      status: "started",
      preCompactTokenCount: 209_146,
    });
    const compactFlush = publisher.reserveFlush(subscribed.ack.subscriptionId);
    assert.ok(compactFlush);
    const compactDeltaFrame = transmit(compactFlush);
    assert.equal(compactDeltaFrame.payload.kind, "deltas");
    const reconstructedCompacting = applyConversationDeltas(
      reconstructed,
      compactDeltaFrame.payload.deltas,
    );
    const compactResync = publisher.resyncReserved(subscribed.ack.subscriptionId, {
      base: null,
      forceSnapshot: true,
    });
    assert.ok(compactResync?.reservation);
    const compactResyncFrame = transmit(compactResync.reservation);
    assert.equal(compactResyncFrame.payload.kind, "snapshot");
    assert.deepEqual(
      reconstructedCompacting.control.activity,
      compactResyncFrame.payload.snapshot.control.activity,
    );
    assert.equal(compactResyncFrame.payload.snapshot.control.activity?.phase, "compacting");
    assert.equal(compactResyncFrame.payload.snapshot.control.activity?.waitWork, undefined);
    assert.equal(compactResyncFrame.payload.snapshot.control.activity?.inputTokens, 209_146);
  });
}

test("L08: waitingForModel survives model_first_content, empty start/whitespace deltas, and shell tool_input_start until visible content arrives", () => {
  const projection = new ProductProjection("sess-l08", "epoch-l08");
  let seq = 0;
  let ts = 10_000;
  const send = (type: SessionEvent["type"], payload: unknown) => {
    ts += 100;
    const event = {
      id: `evt-l08-${++seq}`,
      sessionId: "sess-l08",
      traceId: "trace-l08",
      turnId: "turn-l08",
      timestamp: new Date(ts),
      sequenceNumber: seq,
      type,
      payload,
    } as SessionEvent;
    projection.applyEvent(event);
    return projection.getSnapshot();
  };

  send(SessionEventType.TurnStarted, {
    turnNumber: 1,
    input: "analyze",
    messageId: "u-l08",
  });
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-1",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");

  // 遥测里程碑、空 reasoning_start、空白 delta 与未分类 Bash tool_input_start 均不得提前清空 waitingForModel。
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_first_content",
    attempt: 1,
    requestId: "req-1",
    querySource: "main_turn",
    elapsedMs: 120,
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.ModelStreaming, {
    kind: "reasoning_start",
    delta: "",
    done: false,
    assistantMessageId: "a-1",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.ModelStreaming, {
    kind: "reasoning_delta",
    delta: "   \n ",
    done: false,
    assistantMessageId: "a-1",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");

  // 首条非空 reasoning_delta 到达后立刻清除 waitingForModel，无缝衔接思考行。
  send(SessionEventType.ModelStreaming, {
    kind: "reasoning_delta",
    delta: "Checking imports",
    done: false,
    assistantMessageId: "a-1",
  });
  assert.equal("activity" in projection.getSnapshot().control, false);

  // 下一轮请求：空 text_start、model_first_text、空白 text_delta 和未分类 Bash tool_input_start 仍保留等待态。
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-2",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.ModelNetworkStatus, {
    type: "model_first_text",
    attempt: 1,
    requestId: "req-2",
    querySource: "main_turn",
    elapsedMs: 80,
  });
  send(SessionEventType.ModelStreaming, {
    kind: "text_start",
    delta: "",
    done: false,
    assistantMessageId: "a-2",
  });
  send(SessionEventType.ModelStreaming, {
    kind: "text_delta",
    delta: "\n",
    done: false,
    assistantMessageId: "a-2",
  });
  send(SessionEventType.ModelStreaming, {
    kind: "tool_input_start",
    delta: "",
    done: false,
    assistantMessageId: "a-2",
    toolCallId: "bash-1",
    toolName: "Bash",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");

  // 完整 tool_call 定稿后清除等待态；非 Shell tool_input_start 同样立即清除。
  send(SessionEventType.ModelStreaming, {
    kind: "tool_call",
    delta: "",
    done: false,
    assistantMessageId: "a-2",
    toolCallId: "bash-1",
    toolName: "Bash",
    input: { command: "git status" },
  });
  assert.equal("activity" in projection.getSnapshot().control, false);

  send(SessionEventType.ModelNetworkStatus, {
    type: "model_request_started",
    attempt: 1,
    requestId: "req-3",
    querySource: "main_turn",
  });
  assert.equal(projection.getSnapshot().control.activity?.phase, "waitingForModel");
  send(SessionEventType.ModelStreaming, {
    kind: "tool_input_start",
    delta: "",
    done: false,
    assistantMessageId: "a-3",
    toolCallId: "read-1",
    toolName: "Read",
  });
  assert.equal("activity" in projection.getSnapshot().control, false);
});

for (const deliveryProfile of ["continuous", "replayable"] as const) {
  test(`L08: waitingForModel parity across empty reasoning_start and visible delta for ${deliveryProfile}`, () => {
    const publisher = new ConversationTopicPublisher("sess-l08-parity", "epoch-l08-parity");
    const subscribed = publisher.subscribeReserved({
      connectionId: "client-l08",
      deliveryProfile,
    });
    assert.ok(subscribed.reservation);
    const initial = transmit(subscribed.reservation);
    assert.equal(initial.payload.kind, "snapshot");

    let seq = 0;
    const emit = (type: SessionEvent["type"], payload: unknown) => {
      publisher.ingest({
        id: `evt-p-${++seq}`,
        sessionId: "sess-l08-parity",
        traceId: "trace-l08-parity",
        turnId: "turn-l08-parity",
        timestamp: new Date(20_000 + seq * 100),
        sequenceNumber: seq,
        type,
        payload,
      } as SessionEvent);
    };

    emit(SessionEventType.TurnStarted, { turnNumber: 1, input: "check", messageId: "u1" });
    emit(SessionEventType.ModelNetworkStatus, {
      type: "model_request_started",
      attempt: 1,
      requestId: "r1",
      querySource: "main_turn",
    });
    emit(SessionEventType.ModelNetworkStatus, {
      type: "model_first_content",
      attempt: 1,
      requestId: "r1",
      querySource: "main_turn",
      elapsedMs: 50,
    });
    emit(SessionEventType.ModelStreaming, {
      kind: "reasoning_start",
      delta: "",
      done: false,
      assistantMessageId: "a1",
    });

    const flush1 = publisher.reserveFlush(subscribed.ack.subscriptionId);
    assert.ok(flush1);
    const delta1 = transmit(flush1);
    assert.equal(delta1.payload.kind, "deltas");
    const client1 = applyConversationDeltas(initial.payload.snapshot, delta1.payload.deltas);
    const resync1 = publisher.resyncReserved(subscribed.ack.subscriptionId, {
      base: null,
      forceSnapshot: true,
    });
    assert.ok(resync1?.reservation);
    const snap1 = transmit(resync1.reservation);
    assert.equal(snap1.payload.kind, "snapshot");
    assert.equal(client1.control.activity?.phase, "waitingForModel");
    assert.deepEqual(client1.control.activity, snap1.payload.snapshot.control.activity);

    emit(SessionEventType.ModelStreaming, {
      kind: "reasoning_delta",
      delta: "Tracing",
      done: false,
      assistantMessageId: "a1",
    });
    const flush2 = publisher.reserveFlush(subscribed.ack.subscriptionId);
    assert.ok(flush2);
    const delta2 = transmit(flush2);
    assert.equal(delta2.payload.kind, "deltas");
    const client2 = applyConversationDeltas(client1, delta2.payload.deltas);
    const resync2 = publisher.resyncReserved(subscribed.ack.subscriptionId, {
      base: null,
      forceSnapshot: true,
    });
    assert.ok(resync2?.reservation);
    const snap2 = transmit(resync2.reservation);
    assert.equal(snap2.payload.kind, "snapshot");
    assert.equal(client2.control.activity, undefined);
    assert.deepEqual(client2.control.activity, snap2.payload.snapshot.control.activity);
  });
}
