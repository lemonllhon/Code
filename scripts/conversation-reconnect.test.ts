import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type SessionEvent,
} from "../apps/lcode-cli/packages/contracts/src/index.js";
import {
  PROTOCOL_V4_LIMITS,
  type DeliveryProfileName,
} from "../packages/shared/src/lcode-protocol-v4/index.js";
import { ConversationTopicPublisher } from "../apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/conversation-topic-publisher.js";
import { ConversationProjectionStore } from "../packages/ui/src/features/conversation/timeline/conversationProjectionStore.js";
import { ReplaceableConversationTransport } from "../packages/ui/src/features/conversation/transport/replaceableConversationTransport.js";
import type { ConversationTransport } from "../packages/ui/src/features/conversation/transport/transport.js";

const timeoutMs = PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs;
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

function title(sequenceNumber: number): SessionEvent {
  return {
    id: `event-${sequenceNumber}`,
    sessionId: "remote-task",
    traceId: "trace",
    type: SessionEventType.SessionTitleUpdated,
    timestamp: new Date(sequenceNumber),
    sequenceNumber,
    payload: { title: `Title ${sequenceNumber}` },
  } as SessionEvent;
}

// Real publisher reservations cross the same ACK/activate boundary as the remote transport.
function endpoint(
  publisher: ConversationTopicPublisher,
  connectionId: string,
  deliveryProfile: DeliveryProfileName = "replayable",
) {
  const frames = new Set<Parameters<ConversationTransport["onFrame"]>[0]>();
  const lifecycle = new Set<(state: "available" | "unavailable") => void>();
  const initial = new Map<string, ReturnType<typeof publisher.subscribeReserved>>();
  const recoveries: Parameters<ConversationTransport["resync"]>[0][] = [];
  const emit = (
    result: Pick<NonNullable<ReturnType<typeof publisher.resyncReserved>>, "reservation"> | null,
  ) => {
    if (!result?.reservation) return;
    const { reservation } = result;
    assert.equal(reservation.commit(), true);
    for (const listener of frames) {
      listener(reservation.frame, { deliveryKind: reservation.deliveryKind });
    }
  };
  const transport = {
    subscribe: async (params: Parameters<ConversationTransport["subscribe"]>[0]) => {
      const result = publisher.subscribeReserved({
        connectionId,
        deliveryProfile,
        base: params.base,
      });
      initial.set(result.ack.subscriptionId, result);
      return { ack: result.ack };
    },
    activate: (subscriptionId: string) => {
      const result = initial.get(subscriptionId);
      initial.delete(subscriptionId);
      if (transport.dropInitial) result?.reservation?.commit();
      else emit(result ?? null);
    },
    resync: async (params: Parameters<ConversationTransport["resync"]>[0]) => {
      recoveries.push(params);
      const result = publisher.resyncReserved(params.subscriptionId, params);
      assert.ok(result);
      if (transport.dropRecovery) result.reservation?.commit();
      else emit(result);
      return { ack: result.ack };
    },
    unsubscribe: async (subscriptionId: string) =>
      publisher.unsubscribe(subscriptionId, connectionId),
    onFrame: (listener: Parameters<ConversationTransport["onFrame"]>[0]) => {
      frames.add(listener);
      return () => frames.delete(listener);
    },
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
    onRuntimeLifecycle: (listener: (state: "available" | "unavailable") => void) => {
      lifecycle.add(listener);
      return () => lifecycle.delete(listener);
    },
    dropInitial: false,
    dropRecovery: false,
  };
  return {
    transport,
    recoveries,
    runtime(state: "available" | "unavailable") {
      for (const listener of lifecycle) listener(state);
    },
    flush(subscriptionId: string) {
      const reservation = publisher.reserveFlush(subscriptionId);
      if (reservation) emit({ reservation });
    },
    asTransport: transport as unknown as ConversationTransport,
  };
}

for (const profile of ["continuous", "replayable"] as const) {
  for (const resume of [false, true]) {
    test(`${profile}: slow ${resume ? "resume" : "snapshot"} ACK activates the original subscription`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const publisher = new ConversationTopicPublisher("remote-task", "epoch");
      publisher.ingest(title(1));
      const peer = endpoint(publisher, "slow", profile);
      const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
      const off = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
      t.after(async () => {
        off();
        await store.close();
      });
      if (resume) await store.connect();
      const previous = store.getState().snapshot;
      const subscribe = peer.transport.subscribe;
      const pending = Promise.withResolvers<void>();
      const requests: Parameters<typeof subscribe>[0][] = [];
      peer.transport.subscribe = async (params) => {
        requests.push(params);
        const response = await subscribe(params);
        await pending.promise;
        return response;
      };
      const connecting = store.connect();
      t.mock.timers.tick(timeoutMs);
      await connecting;
      assert.equal(store.getState().lastError, "fault.subscription.subscribeAckTimedOut");
      assert.equal(store.getState().status, "connecting");
      assert.equal(store.getState().syncing, true);
      assert.equal(store.getState().snapshot, previous);
      t.mock.timers.tick(6_072);
      if (resume) peer.runtime("available");
      pending.resolve();
      await nextTurn();
      assert.equal(requests.length, 1, "a slow cold start must not subscribe twice");
      assert.deepEqual(requests[0]?.base, previous ? { logEpoch: "epoch", seq: 1 } : undefined);
      assert.equal(store.getState().status, "live");
      assert.equal(store.getState().lastError, null);
      assert.equal(store.getState().syncing, false);
      assert.equal(store.getState().snapshot?.seq, 1);
      if (resume) assert.equal(store.getState().snapshot, previous);
      publisher.ingest(title(2));
      peer.flush(store.getState().subscriptionId!);
      assert.equal(store.getState().snapshot?.seq, 2);
      assert.equal(store.getState().lastUpdateIsOnlineDelta, true);
      assert.deepEqual(peer.recoveries, []);
    });
  }

  test(`${profile}: ACK without initial delivery cannot replenish runtime retries`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const publisher = new ConversationTopicPublisher("remote-task", "epoch");
    publisher.ingest(title(1));
    const peer = endpoint(publisher, "flapping-after-ack", profile);
    const subscribe = peer.transport.subscribe;
    let attempts = 0;
    peer.transport.subscribe = async (params) => {
      attempts++;
      peer.runtime("available");
      return subscribe(params);
    };
    const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
    const off = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
    t.after(async () => {
      off();
      await store.close();
    });
    peer.transport.dropInitial = true;
    await store.connect();
    const interrupt = async (delay: number) => {
      peer.runtime("unavailable");
      t.mock.timers.tick(delay);
      await nextTurn();
    };
    for (const delay of [250, 1000, 3000, 3000]) await interrupt(delay);
    assert.equal(attempts, 4);
    assert.equal(store.getState().status, "error");
    await store.retry();
    await interrupt(250);
    peer.transport.dropInitial = false;
    await interrupt(1000);
    assert.equal(store.getState().syncing, false);
    assert.equal(store.getState().snapshot?.seq, 1);
    await interrupt(250);
    assert.equal(store.getState().syncing, false);
    assert.equal(attempts, 8);
  });

  test(`${profile}: repeated spawn before subscription ACK exhausts the retry budget`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const publisher = new ConversationTopicPublisher("remote-task", "epoch");
    publisher.ingest(title(1));
    const peer = endpoint(publisher, "flapping", profile);
    const subscribe = peer.transport.subscribe;
    let attempts = 0;
    const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
    const off = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
    t.after(async () => {
      off();
      await store.close();
    });
    await store.connect();
    peer.transport.subscribe = async () => {
      attempts++;
      peer.runtime("available");
      peer.runtime("unavailable");
      throw new Error("fault.subscription.runtimeRestarted");
    };
    peer.runtime("unavailable");
    for (const delay of [250, 1000, 3000, 3000]) {
      t.mock.timers.tick(delay);
      await nextTurn();
    }
    assert.equal(attempts, 3);
    assert.equal(store.getState().status, "error");
    assert.equal(store.getState().snapshot?.seq, 1);
    peer.runtime("available");
    await nextTurn();
    assert.equal(attempts, 3);
    peer.transport.subscribe = subscribe;
    await store.retry();
    assert.equal(store.getState().status, "live");
  });

  test(`${profile}: reconnect to the same publisher settles without any new task output`, async (t) => {
    const publisher = new ConversationTopicPublisher("remote-task", "epoch");
    publisher.ingest(title(1));
    const first = endpoint(publisher, "first", profile);
    const transport = new ReplaceableConversationTransport(first.asTransport);
    const store = new ConversationProjectionStore(publisher.topic, transport);
    const offFrame = transport.onFrame((frame, context) => store.handleFrame(frame, context));
    t.after(async () => {
      offFrame();
      await store.close();
    });
    await store.connect();
    const snapshot = store.getState().snapshot;
    assert.equal(snapshot?.seq, 1);
    assert.equal(store.getState().syncing, false);
    const second = endpoint(publisher, "second", profile);
    transport.replace(second.asTransport);
    await nextTurn();
    assert.equal(store.getState().snapshot, snapshot, "resume retains the loaded projection");
    assert.equal(
      store.getState().syncing,
      false,
      "an aligned resume must still complete initial delivery",
    );
    assert.equal(store.getState().lastUpdateIsOnlineDelta, false);
    assert.deepEqual(second.recoveries, [], "normal resume needs no timeout or snapshot fallback");
    publisher.ingest(title(2));
    second.flush(store.getState().subscriptionId!);
    assert.equal(store.getState().snapshot?.seq, 2);
    assert.equal(store.getState().lastUpdateIsOnlineDelta, true);
  });
}

for (const delay of [0, timeoutMs + 1]) {
  test(`ACK after ${delay}ms starts a fresh initial delivery deadline and recovers the same subscription`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const publisher = new ConversationTopicPublisher("remote-task", "epoch");
    publisher.ingest(title(1));
    const peer = endpoint(publisher, "connection");
    peer.transport.dropInitial = true;
    const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
    const offFrame = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
    t.after(async () => {
      offFrame();
      await store.close();
    });
    const initial = await peer.transport.subscribe({ topic: publisher.topic });
    const pending = Promise.withResolvers<typeof initial>();
    peer.transport.subscribe = () => pending.promise;
    const connecting = store.connect();
    t.mock.timers.tick(delay);
    pending.resolve(initial);
    await connecting;
    await nextTurn();
    const subscriptionId = store.getState().subscriptionId;
    assert.equal(subscriptionId, initial.ack.subscriptionId);
    assert.equal(store.getState().syncing, true);
    t.mock.timers.tick(timeoutMs - 1);
    assert.equal(peer.recoveries.length, 0);
    t.mock.timers.tick(1);
    await nextTurn();
    assert.deepEqual(peer.recoveries, [{ subscriptionId, base: null, forceSnapshot: true }]);
    assert.equal(store.getState().subscriptionId, subscriptionId);
    assert.equal(store.getState().snapshot?.seq, 1);
    assert.equal(store.getState().syncing, false);
    t.mock.timers.tick(timeoutMs * 4);
    assert.equal(peer.recoveries.length, 1, "successful recovery cancels both deadlines");
  });
}

test("a transport rejection replaces the local slow-subscription notice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  const pending = Promise.withResolvers<never>();
  peer.transport.subscribe = () => pending.promise;
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  t.after(() => store.close());
  const connecting = store.connect();
  t.mock.timers.tick(timeoutMs);
  await connecting;
  pending.reject(new Error("fault.proto.sessionNotFound"));
  await nextTurn();
  assert.equal(store.getState().status, "error");
  assert.equal(store.getState().lastError, "fault.proto.sessionNotFound");
});

test("a missing subscribe ACK times out; retry works and releases a late old ACK", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  const subscribe = peer.transport.subscribe;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof subscribe>>>();
  const old = await subscribe({ topic: publisher.topic });
  const unsubscribed: string[] = [];
  const unsubscribe = peer.transport.unsubscribe;
  peer.transport.unsubscribe = async (id) => {
    unsubscribed.push(id);
    await unsubscribe(id);
  };
  peer.transport.subscribe = () => pending.promise;
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  const offFrame = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
  t.after(async () => {
    offFrame();
    await store.close();
  });
  const connecting = store.connect();
  t.mock.timers.tick(timeoutMs);
  await nextTurn();
  assert.equal(store.getState().status, "connecting");
  assert.equal(store.getState().syncing, true);
  await connecting;
  peer.transport.subscribe = subscribe;
  const retry = store.retry();
  assert.equal(store.getState().lastError, null, "retry clears the old waiting notice immediately");
  await retry;
  const activeId = store.getState().subscriptionId;
  pending.resolve(old);
  await nextTurn();
  assert.deepEqual(unsubscribed, [old.ack.subscriptionId]);
  assert.equal(store.getState().subscriptionId, activeId);
  assert.equal(store.getState().status, "live");
  assert.equal(store.getState().syncing, false);
});

for (const delay of [0, timeoutMs]) {
  test(`an abandoned subscribe after ${delay}ms cannot suppress the next runtime's available signal`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const publisher = new ConversationTopicPublisher("remote-task", "epoch");
    const peer = endpoint(publisher, "connection");
    const subscribe = peer.transport.subscribe;
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof subscribe>>>();
    peer.transport.subscribe = () => pending.promise;
    const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
    const offFrame = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
    t.after(async () => {
      offFrame();
      await store.close();
    });
    const connecting = store.connect();
    t.mock.timers.tick(delay);
    await nextTurn();
    peer.runtime("unavailable");
    peer.transport.subscribe = subscribe;
    peer.runtime("available");
    await nextTurn();
    assert.equal(store.getState().status, "live");
    assert.equal(store.getState().syncing, false);
    await connecting;
    pending.reject(new Error("old runtime was replaced"));
    await nextTurn();
    t.mock.timers.tick(timeoutMs * 4);
    assert.equal(store.getState().status, "live");
  });
}

test("an unanswered recovery fails within a deadline and ignores its late result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  peer.transport.dropInitial = true;
  const pending = Promise.withResolvers<Awaited<ReturnType<ConversationTransport["resync"]>>>();
  let requests = 0;
  peer.transport.resync = () => {
    requests++;
    return pending.promise;
  };
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  t.after(() => store.close());
  await store.connect();
  t.mock.timers.tick(timeoutMs);
  assert.equal(requests, 1);
  t.mock.timers.tick(timeoutMs);
  assert.equal(store.getState().status, "error");
  assert.equal(store.getState().syncing, false);
  assert.match(store.getState().lastError ?? "", /TimedOut/);
  pending.resolve({
    ack: { subscriptionId: store.getState().subscriptionId!, mode: "snapshot", logEpoch: "epoch" },
  });
  await nextTurn();
  assert.equal(store.getState().status, "error");
  t.mock.timers.tick(timeoutMs * 4);
  assert.equal(requests, 1, "no automatic reconnect storm");
});

test("a peer omitting an aligned initial frame recovers using the retained base", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  publisher.ingest(title(1));
  const peer = endpoint(publisher, "connection");
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  const offFrame = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
  t.after(async () => {
    offFrame();
    await store.close();
  });
  await store.connect();
  const snapshot = store.getState().snapshot;
  peer.transport.dropInitial = true;
  await store.connect();
  t.mock.timers.tick(timeoutMs);
  await nextTurn();
  assert.deepEqual(peer.recoveries, [
    {
      subscriptionId: store.getState().subscriptionId,
      base: { logEpoch: "epoch", seq: 1 },
    },
  ]);
  assert.equal(store.getState().snapshot, snapshot);
  assert.equal(store.getState().syncing, false);
});

test("recovery ACK without its frame also leaves syncing within a deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  peer.transport.dropInitial = true;
  peer.transport.dropRecovery = true;
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  t.after(() => store.close());
  await store.connect();
  t.mock.timers.tick(timeoutMs);
  await nextTurn();
  assert.equal(peer.recoveries.length, 1);
  assert.equal(store.getState().syncing, true);
  t.mock.timers.tick(timeoutMs);
  assert.equal(store.getState().lastError, "fault.subscription.recoveryFrameTimedOut");
  assert.equal(store.getState().status, "error");
  assert.equal(store.getState().syncing, false);
});

test("closing a pending subscribe immediately releases the local wait and fences its late ACK", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  const initial = await peer.transport.subscribe({ topic: publisher.topic });
  const pending = Promise.withResolvers<typeof initial>();
  peer.transport.subscribe = () => pending.promise;
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  const connecting = store.connect();
  await store.close();
  await connecting;
  pending.resolve(initial);
  await nextTurn();
  assert.equal(publisher.hasSubscribers(), false);
  t.mock.timers.tick(timeoutMs * 3);
  assert.equal(store.getState().status, "closed");
});

test("a closed or superseded subscription cannot trigger an initial-delivery watchdog", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const publisher = new ConversationTopicPublisher("remote-task", "epoch");
  const peer = endpoint(publisher, "connection");
  peer.transport.dropInitial = true;
  const store = new ConversationProjectionStore(publisher.topic, peer.asTransport);
  const offFrame = peer.transport.onFrame((frame, context) => store.handleFrame(frame, context));
  t.after(() => offFrame());
  await store.connect();
  t.mock.timers.tick(timeoutMs / 2);
  peer.transport.dropInitial = false;
  await store.connect();
  assert.equal(store.getState().syncing, false);
  t.mock.timers.tick(timeoutMs);
  assert.equal(peer.recoveries.length, 0);
  peer.transport.dropInitial = true;
  await store.connect();
  await store.close();
  t.mock.timers.tick(timeoutMs * 2);
  assert.equal(peer.recoveries.length, 0);
  assert.equal(store.getState().status, "closed");
});
