import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import {
  conversationSnapshotSchema,
  conversationTopicFrameSchema,
  applyConversationDeltas,
  encodeTopicWireFrames,
  measureTopicNotificationEnvelopeBytes,
  TopicWireFrameAssembler,
  type ConversationTopicFrame,
} from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import type { TopicFrameReservation } from "./topic-frame-reservation.js";

function facts(sessionId = "session-one", querySource = "main_turn") {
  let sequenceNumber = 0;
  const event = (type: SessionEvent["type"], payload: unknown, turnId = "turn-one") =>
    ({
      id: `event-${++sequenceNumber}`,
      sessionId,
      traceId: "trace-one",
      turnId,
      timestamp: new Date(sequenceNumber * 100),
      sequenceNumber,
      type,
      payload,
    }) as SessionEvent;
  const start = () => event(SessionEventType.TurnStarted, { input: "测试", turnNumber: 1 });
  const network = (type: string, requestId: string, extra = {}, turnId = "turn-one") =>
    event(SessionEventType.ModelNetworkStatus, { type, requestId, querySource, ...extra }, turnId);
  const completed = (requestId = "request-one") =>
    network("model_request_completed", requestId, {
      durationMs: 2_000,
      usage: { inputTokens: 1_000, outputTokens: 100, reasoningTokens: 90 },
    });
  return { event, start, network, completed };
}

test("等待阶段只接受当前请求的一次有效结果，不接受过期、越界、辅助或结束后的更新", () => {
  const f = facts();
  const projection = new ProductProjection("session-one", "epoch-one");
  const send = (e: SessionEvent) => projection.applyEvent(e);
  const activity = () => projection.getSnapshot().control.activity;
  const work = { comparedEdits: 2, newDiagnostics: 0 };
  const done = (requestId: string) =>
    f.event(SessionEventType.ModelWaitPrepared, { requestId, work });
  send(f.start());
  send(f.network("model_request_started", "one"));
  send(f.network("model_request_started", "two"));
  const before = activity();
  send(done("one"));
  send(f.network("model_stream_stalled", "one"));
  send(f.network("model_request_completed", "one"));
  send(f.network("model_request_failed", "one"));
  send(f.event(SessionEventType.ModelWaitPrepared, { requestId: "two", work }, "other"));
  send(
    f.event(SessionEventType.ModelWaitPrepared, {
      requestId: "two",
      work: { ...work, path: "invalid" },
    }),
  );
  send(f.network("model_stream_stalled", "two", { querySource: "title" }));
  assert.ok(before);
  assert.equal(activity(), before);
  send(done("two"));
  assert.deepEqual(activity()?.waitWork, work);
  send(f.network("model_retry_scheduled", "one", { attempt: 1, maxAttempts: 3, delayMs: 500 }));
  assert.equal(projection.getSnapshot().control.apiRetry, null);
  const after = activity();
  send(done("two"));
  assert.equal(activity(), after);
  send(f.network("model_stream_stalled", "two"));
  assert.equal(activity()?.waitStage, "stalled");
  send(f.network("model_request_started", "three"));
  assert.equal(activity()?.waitWork, undefined);
  assert.equal(activity()?.waitStage, undefined);
  send(
    f.event(SessionEventType.ModelStreaming, {
      kind: "text_delta",
      delta: "answer",
      done: false,
      assistantMessageId: "answer1",
    }),
  );
  send(done("three"));
  send(f.network("model_stream_stalled", "three"));
  assert.equal(activity(), undefined);
});

test("主会话和工作流子会话直接投影真实请求均速，ModelComplete 不丢新状态", () => {
  for (const querySource of ["main_turn", "subagent", "workflow_child"]) {
    const f = facts("session-one", querySource);
    const projection = new ProductProjection("session-one", "epoch-one");
    projection.applyEvent(f.start());
    projection.applyEvent(f.network("model_request_started", "request-one"));
    assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, "request-one");
    projection.applyEvent(f.completed());
    const output = projection.getSnapshot().usage.modelOutput;
    assert.equal(output?.activeRequestId, null);
    assert.equal(output?.lastRequest?.outputTokens, 100);
    assert.equal(output?.lastRequest?.durationMs, 2_000);
    assert.equal(projection.getSnapshot().usage.cumulative.outputTokens, 0);
    projection.applyEvent(f.completed());
    assert.deepEqual(projection.getSnapshot().usage.modelOutput, output);
    projection.applyEvent(
      f.event(SessionEventType.ModelComplete, {
        querySource,
        content: "",
        stopReason: "tool-calls",
        usage: { outputTokens: 100 },
      }),
    );
    assert.deepEqual(projection.getSnapshot().usage.modelOutput, output);
    assert.equal(projection.getSnapshot().usage.cumulative.outputTokens, 100);
    projection.applyEvent(f.event(SessionEventType.TurnComplete, { resultType: "success" }));
    assert.deepEqual(projection.getSnapshot().usage.modelOutput, output);
    conversationSnapshotSchema.parse(projection.getSnapshot());
  }
});

test("旧请求、外部会话与维护请求不能污染当前统计，停止和新轮次清理", () => {
  const f = facts();
  const projection = new ProductProjection("session-one", "epoch-one");
  projection.applyEvent(f.start());
  projection.applyEvent(f.network("model_request_started", "request-one"));
  projection.applyEvent(f.network("model_request_started", "request-two"));
  projection.applyEvent(f.completed("request-one"));
  assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, "request-two");
  projection.applyEvent(
    f.network("model_request_completed", "request-two", {
      durationMs: 2_000,
      usage: { outputTokens: 100 },
      querySource: "session_title",
    }),
  );
  projection.applyEvent({
    ...f.completed("request-two"),
    sessionId: "other-session",
  } as SessionEvent);
  assert.equal(projection.getSnapshot().usage.modelOutput?.lastRequest, null);
  projection.applyEvent(f.network("model_request_failed", "request-two", { retryable: true }));
  assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, null);
  projection.applyEvent(f.network("model_request_started", "request-three"));
  projection.applyEvent(f.event(SessionEventType.TurnComplete, { resultType: "cancelled" }));
  assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, null);
  projection.applyEvent(f.completed("request-three"));
  assert.equal(projection.getSnapshot().usage.modelOutput?.lastRequest, null);
  projection.applyEvent(
    f.event(SessionEventType.TurnStarted, { input: "第二轮", turnNumber: 2 }, "turn-two"),
  );
  assert.equal(projection.getSnapshot().usage.modelOutput, null);
  projection.applyEvent(f.network("model_request_started", "request-four", {}, "turn-two"));
  projection.applyEvent(f.completed("request-three"));
  assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, "request-four");
});

test("未知或无效用量/耗时不伪装成准确均速，旧快照继续可读", () => {
  for (const extra of [
    { durationMs: 0, usage: { outputTokens: 100 } },
    { durationMs: Number.NaN, usage: { outputTokens: 100 } },
    { durationMs: 2_000, usage: {} },
    { durationMs: 2_000, usage: { outputTokens: 0 } },
    { durationMs: 2_000, usage: { outputTokens: -1 } },
  ]) {
    const f = facts();
    const projection = new ProductProjection("session-one", "epoch-one");
    projection.applyEvent(f.start());
    projection.applyEvent(f.network("model_request_started", "request-one"));
    projection.applyEvent(f.network("model_request_completed", "request-one", extra));
    assert.equal(projection.getSnapshot().usage.modelOutput?.lastRequest, null);
    conversationSnapshotSchema.parse(projection.getSnapshot());
  }
  conversationSnapshotSchema.parse(new ProductProjection("old-session", "epoch-old").getSnapshot());
});

test("同轮后续请求缺失有效用量或耗时时保留前次有效 lastRequest，新轮次照常清空", () => {
  const f = facts();
  const projection = new ProductProjection("session-one", "epoch-one");
  projection.applyEvent(f.start());
  projection.applyEvent(f.network("model_request_started", "request-one"));
  projection.applyEvent(f.completed("request-one"));
  const firstValid = projection.getSnapshot().usage.modelOutput?.lastRequest;
  assert.equal(firstValid?.requestId, "request-one");
  assert.equal(firstValid?.outputTokens, 100);

  // 同轮第二次请求完成但缺失用量，不应把已有有效均速覆写为 null 造成状态栏闪烁。
  projection.applyEvent(f.network("model_request_started", "request-two"));
  projection.applyEvent(
    f.network("model_request_completed", "request-two", { durationMs: 1_500, usage: {} }),
  );
  assert.equal(projection.getSnapshot().usage.modelOutput?.activeRequestId, null);
  assert.deepEqual(projection.getSnapshot().usage.modelOutput?.lastRequest, firstValid);

  // 新轮次仍清空旧轮统计。
  projection.applyEvent(
    f.event(SessionEventType.TurnStarted, { input: "第二轮", turnNumber: 2 }, "turn-two"),
  );
  assert.equal(projection.getSnapshot().usage.modelOutput, null);
});

function transmit(reservation: TopicFrameReservation<ConversationTopicFrame>, fragmented: boolean) {
  const assembler = new TopicWireFrameAssembler(conversationTopicFrameSchema);
  const frames = encodeTopicWireFrames(reservation.frame, {
    ...reservation,
    topic: reservation.frame.topic,
    subscriptionId: reservation.frame.subscriptionId,
    ...(fragmented ? { maxPhysicalFrameBytes: 2_048 } : {}),
    measurePhysicalFrameBytes: (wire) => measureTopicNotificationEnvelopeBytes(wire).maxBytes,
  }).flatMap((wire) => assembler.accept(wire, 100));
  assert.equal(frames.length, 1);
  assert.equal(reservation.commit(), true);
  const complete = frames[0];
  assert.ok(complete?.kind === "complete");
  return complete.frame;
}

for (const profile of ["continuous", "replayable"] as const) {
  for (const fragmented of [false, true]) {
    test(`${profile} ${fragmented ? "分片" : "完整帧"}在线与恢复均携带同一请求统计`, () => {
      const f = facts("session-one", "workflow_child");
      const publisher = new ConversationTopicPublisher("session-one", "epoch-one");
      const subscribed = publisher.subscribeReserved({
        connectionId: "connection-one",
        deliveryProfile: profile,
      });
      assert.ok(subscribed.reservation);
      const initial = transmit(subscribed.reservation, fragmented);
      assert.ok(initial.payload.kind === "snapshot");
      publisher.ingest(f.start());
      publisher.ingest(f.network("model_request_started", "request-one"));
      publisher.ingest(f.completed());
      const online = publisher.reserveFlush(subscribed.ack.subscriptionId);
      assert.ok(online);
      const deltaFrame = transmit(online, fragmented);
      assert.ok(deltaFrame.payload.kind === "deltas");
      const client = applyConversationDeltas(initial.payload.snapshot, deltaFrame.payload.deltas);
      assert.equal(client.usage.modelOutput?.lastRequest?.outputTokens, 100);
      conversationSnapshotSchema.parse(client);
      const resync = publisher.resyncReserved(subscribed.ack.subscriptionId, {
        base: null,
        forceSnapshot: true,
      });
      assert.ok(resync?.reservation);
      const recovered = transmit(resync.reservation, fragmented);
      assert.ok(recovered.payload.kind === "snapshot");
      assert.deepEqual(recovered.payload.snapshot.usage.modelOutput, client.usage.modelOutput);
    });
  }
}
