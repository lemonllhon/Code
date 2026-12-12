import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { conversationTopicFrameSchema } from "@lcode/shared/lcode-protocol-v4";
import { ProductProjection } from "./product-projection.js";
import { ConversationV4Gateway } from "./v4-gateway.js";

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const)
  test(`checkout hold retains the original live command and paused item for ${clientMode}`, async () => {
    const gateway = new ConversationV4Gateway({
      sessionExists: () => true,
      emitWireFrame() {},
      executeCommand: async () => assert.fail("unexpected execution"),
    });
    let sequenceNumber = 0;
    const send = (type: SessionEvent["type"], payload: unknown) =>
      gateway.ingest("session", {
        id: `event-${++sequenceNumber}`,
        sessionId: "session",
        traceId: "trace",
        turnId: "turn",
        timestamp: new Date(sequenceNumber),
        sequenceNumber,
        type,
        payload,
      } as SessionEvent);
    const pendingInputId = "queue-first";
    const inputId = "first";
    try {
      send(SessionEventType.TurnSteerQueued, {
        pendingInputId,
        inputId,
        input: "queued text",
        queueLength: 1,
        delivery: "queue",
      });
      send(SessionEventType.TurnSteerDispatchChanged, {
        pendingInputId,
        reservationId: "attempt",
        state: "promoting",
      });
      assert.equal(gateway.hasWorkKeepingAgentResident(), true);
      send(SessionEventType.TurnError, {
        inputId,
        turnPhase: "checkout_execution_lease",
        error: {
          type: "unknown_error",
          code: "SOURCE_CHECKOUT_MISSING",
          message: "Git worktree not found.",
        },
      });
      send(SessionEventType.TurnSteerDispatchChanged, { pendingInputId, state: "queued" });
      assert.equal(gateway.hasWorkKeepingAgentResident(), true);
      const subscription = await gateway.subscribe({
        topic: "conversation/session",
        connectionId: "view",
        clientMode,
      });
      const restored = await gateway.resyncReserved({
        topic: "conversation/session",
        connectionId: "view",
        subscriptionId: subscription.ack.subscriptionId,
        base: null,
      });
      for (const wire of [subscription.initialFrame, restored.initialFrame]) {
        const frame = conversationTopicFrameSchema.parse(wire);
        if (frame.payload.kind !== "snapshot") assert.fail("Expected snapshot");
        const { queue, control } = frame.payload.snapshot;
        assert.equal(control.lastError?.code, "SOURCE_CHECKOUT_MISSING");
        assert.equal(queue.autoDrain, false);
        assert.equal(queue.items.length, 1);
        assert.equal(queue.items[0]?.sourceCommandId, inputId);
        assert.equal(queue.items[0]?.dispatch.state, "queued");
      }
      assert.ok(restored.commit());
    } finally {
      gateway.dispose();
    }
  });

for (const cold of [false, true])
  for (const source of ["other-session", "session_title", "project_memory_extract"])
    test(`SR-11 retry isolation: cold=${cold}, source=${source}`, () => {
      const projection = new ProductProjection("fixture", "epoch");
      let sequenceNumber = 0;
      if (cold) projection.beginHydrationReplay();
      const apply = (type: SessionEvent["type"], payload: unknown, sessionId = "fixture") => {
        const event = {
          id: `event-${++sequenceNumber}`,
          sessionId,
          traceId: "trace",
          turnId: "turn",
          timestamp: new Date(sequenceNumber),
          sequenceNumber,
          type,
          payload,
        } as SessionEvent;
        if (cold) projection.applyHydrationEvent(event);
        else projection.applyEvent(event);
      };
      apply(SessionEventType.TurnStarted, { turnNumber: 1, input: "synthetic", messageId: "user" });
      const retry = {
        type: "model_retry_scheduled",
        attempt: 5,
        maxAttempts: 11,
        delayMs: 100,
        reason: "network_error",
        requestId: "foreground",
        querySource: "subagent",
      };
      const foreignSession = source === "other-session" ? "other" : "fixture";
      const querySource = source === "other-session" ? "subagent" : source;
      apply(SessionEventType.ModelNetworkStatus, { ...retry, querySource }, foreignSession);
      assert.equal(projection.getSnapshot().control.apiRetry, null);
      apply(SessionEventType.ModelNetworkStatus, retry);
      const ownRetry = structuredClone(projection.getSnapshot().control.apiRetry);
      assert.equal(ownRetry?.attempt, 5);
      for (const type of [
        "model_request_started",
        "model_request_completed",
        "model_request_failed",
      ])
        apply(
          SessionEventType.ModelNetworkStatus,
          { type, attempt: 1, retryable: false, requestId: "foreign", querySource },
          foreignSession,
        );
      assert.deepEqual(projection.getSnapshot().control.apiRetry, ownRetry);
      if (cold) projection.completeHydrationReplay();
    });

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const)
  test(`fast-speed TurnError attribution survives ${clientMode} recovery without auto speedFallback`, async () => {
    const gateway = new ConversationV4Gateway(
      { sessionExists: () => true, emitWireFrame() {}, executeCommand: async () => undefined },
      { now: () => 1000, createLogEpoch: () => "epoch" },
    );
    let sequenceNumber = 0;
    const send = (type: SessionEvent["type"], payload: unknown, turnId = "current") => {
      gateway.ingest("session", {
        id: `event-${++sequenceNumber}`,
        sessionId: "session",
        traceId: "trace",
        turnId,
        timestamp: new Date(sequenceNumber),
        sequenceNumber,
        type,
        payload,
      } as SessionEvent);
    };
    const speedFailure = {
      requestedSpeed: "fast" as const,
      suggestedSpeed: "default" as const,
      cause: "interrupted" as const,
    };
    try {
      send(SessionEventType.TurnStarted, { turnNumber: 1, input: "synthetic", messageId: "user" });
      send(SessionEventType.ModelSelected, {
        modelSelection: { providerId: "relay", modelId: "model", options: { speed: "fast" } },
      });
      // 即使收到带旧 speedFallback 字段的完成事件，投影也不主动改写 config.speedFallback。
      send(SessionEventType.ModelNetworkStatus, {
        type: "model_request_completed",
        querySource: "main_turn",
        providerId: "relay",
        modelId: "model",
        attempt: 1,
        requestId: "req-1",
        speedFallback: { from: "fast", to: "standard" },
      });
      send(SessionEventType.TurnError, {
        error: {
          type: "ModelError",
          code: "model_request_failed",
          message: "Stream disconnected",
          retryable: false,
          attribution: {
            source: "network",
            reason: "stream_idle_timeout",
            speedFailure,
          },
        },
      });
      const subscribed = await gateway.subscribe({
        topic: "conversation/session",
        connectionId: "view",
        clientMode,
      });
      const read = (wire: unknown) => {
        const frame = conversationTopicFrameSchema.parse(wire);
        if (frame.payload.kind !== "snapshot") throw new Error("Expected snapshot");
        return frame.payload.snapshot;
      };
      const snap = read(subscribed.initialFrame);
      assert.equal(snap.config.speedFallback, undefined);
      assert.equal(snap.config.modelSelection?.options?.speed, "fast");
      assert.deepEqual(snap.control.lastError?.attribution?.speedFailure, speedFailure);
      const recovery = await gateway.resyncReserved({
        topic: "conversation/session",
        connectionId: "view",
        subscriptionId: subscribed.ack.subscriptionId,
        base: null,
      });
      const recovered = read(recovery.initialFrame);
      assert.equal(recovered.config.speedFallback, undefined);
      assert.deepEqual(recovered.control.lastError?.attribution?.speedFailure, speedFailure);
      assert.equal(recovery.commit(), true);
    } finally {
      gateway.dispose();
    }
  });

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const)
  test(`SR-11 gateway: concurrent independent / detached child snapshots and recovery (${clientMode})`, async () => {
    const gateway = new ConversationV4Gateway(
      {
        sessionExists: (id) => id !== "child",
        emitWireFrame() {},
        executeCommand: async () => undefined,
      },
      { now: () => 1000, createLogEpoch: () => "epoch" },
    );
    const sessions = ["parent", "independent", "child"];
    const event = (
      sessionId: string,
      sequenceNumber: number,
      type: SessionEvent["type"],
      payload: unknown,
    ) =>
      ({
        id: `${sessionId}-${sequenceNumber}`,
        sessionId,
        traceId: "trace",
        turnId: `turn-${sessionId}`,
        timestamp: new Date(sequenceNumber),
        sequenceNumber,
        type,
        payload,
      }) as SessionEvent;
    const ingest = (fact: SessionEvent) => {
      if (String(fact.sessionId) === "child")
        gateway.ingestDetachedLiveSession("child", fact, "parent");
      else gateway.ingest(String(fact.sessionId), fact);
    };
    try {
      for (const [index, id] of sessions.entries()) {
        ingest(
          event(id, 1, SessionEventType.TurnStarted, {
            turnNumber: 1,
            input: "synthetic",
            messageId: `${id}-user`,
          }),
        );
        ingest(
          event(id, 2, SessionEventType.ModelNetworkStatus, {
            type: "model_retry_scheduled",
            querySource: id === "child" ? "subagent" : "main_turn",
            attempt: 5 + index * 2,
            maxAttempts: 11,
            delayMs: 100,
            reason: "network_error",
            requestId: `${id}-request`,
          }),
        );
      }
      const subscriptions = [];
      for (const [index, id] of sessions.entries()) {
        const subscribed = await gateway.subscribe({
          topic: `conversation/${id}`,
          connectionId: "view",
          clientMode,
        });
        const frame = subscribed.initialFrame!;
        assert.equal(frame.payload.kind, "snapshot");
        if (frame.payload.kind !== "snapshot") throw new Error("expected initial snapshot");
        assert.equal(frame.payload.snapshot.control.apiRetry?.attempt, 5 + index * 2);
        subscriptions.push({ id, subscriptionId: subscribed.ack.subscriptionId });
      }
      ingest(
        event("child", 3, SessionEventType.ModelNetworkStatus, {
          type: "model_request_completed",
          querySource: "subagent",
          requestId: "child-request",
          attempt: 1,
        }),
      );
      for (const [index, { id, subscriptionId }] of subscriptions.entries()) {
        const recovery = await gateway.resyncReserved({
          topic: `conversation/${id}`,
          connectionId: "view",
          subscriptionId,
          base: null,
        });
        const frame = conversationTopicFrameSchema.parse(recovery.initialFrame);
        assert.equal(frame.payload.kind, "snapshot");
        if (frame.payload.kind !== "snapshot") throw new Error("expected recovery snapshot");
        assert.equal(frame.payload.snapshot.control.phase, "running");
        assert.equal(
          frame.payload.snapshot.control.apiRetry?.attempt ?? null,
          id === "child" ? null : 5 + index * 2,
        );
        assert.ok(recovery.initialWires.every((wire) => wire.deliveryKind === "recovery"));
        assert.equal(recovery.commit(), true);
      }
    } finally {
      gateway.dispose();
    }
  });
