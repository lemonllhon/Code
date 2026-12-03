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
    assert.equal(compactResyncFrame.payload.snapshot.control.activity?.inputTokens, 209_146);
  });
}
