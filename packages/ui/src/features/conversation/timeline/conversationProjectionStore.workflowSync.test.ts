import assert from "node:assert/strict";
import test from "node:test";
import {
  PROTOCOL_V4_LIMITS,
  conversationSnapshotSchema,
  type ConversationSnapshot,
  type ConversationTopicFrame,
  type V4ConversationSubscribeResult,
} from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";
import { resolveTerminalFailedSendCommandId } from "./conversationProjectionHelpers.js";
import { ConversationProjectionStore } from "./conversationProjectionStore.js";
import { pendingCommandRegistry } from "@/features/conversation/transport/pendingCommandRegistry.js";
import type { ConversationTransport } from "@/features/conversation/transport/transport.js";
import { waitForWorktreeRepair } from "./worktreeRepair.js";

const topic = "conversation/workflow-parent";
function snapshot(seq = 1): ConversationSnapshot {
  return conversationSnapshotSchema.parse({
    protocolVersion: 1,
    sessionId: "workflow-parent",
    logEpoch: "epoch",
    seq,
    revision: seq,
    control: {
      phase: "running",
      sessionEnded: false,
      canStop: true,
      stopState: "stoppable",
      stopTargetKind: "assistant",
      activeWorks: [],
      lastError: null,
      apiRetry: null,
    },
    availability: Object.fromEntries(
      [
        "fork",
        "compact",
        "switchModelConfig",
        "setFollowupMode",
        "queueEdit",
        "sendQueuedNow",
        "pauseGoal",
        "resumeGoal",
      ].map((key) => [key, { allowed: true }]),
    ),
    inputRouting: { mode: "enqueue" },
    config: { provider: "fixture", model: "fixture", thought: "", followupMode: "queue" },
    usage: {
      contextWindow: null,
      cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
    rows: { window: [], totalCount: 0, firstRowId: null },
    queue: { items: [], autoDrain: true },
    pendingInteractions: [],
    pendingCommands: [],
    backgroundWorks: [],
    goal: null,
    plan: null,
    workflowRuns: {
      revision: seq,
      runs: [
        {
          runId: "run",
          status: "running",
          actors: [],
          usage: { spentTokens: 0, nodesUsed: 1 },
          lastEventSequence: seq,
          nodes: [
            {
              siteId: "ask#1",
              ordinal: 1,
              phase: "executing",
              activity: {
                kind: "model",
                observedAt: 1_000,
                since: 900,
                requestsCompleted: 0,
                toolCalls: 0,
              },
            },
          ],
        },
      ],
    },
  });
}
function frame(subscriptionId: string, seq: number, from?: number): ConversationTopicFrame {
  return {
    topic,
    subscriptionId,
    fromSeq: from ?? 0,
    toSeq: seq,
    sentAt: 5_000,
    payload:
      from === undefined
        ? { kind: "snapshot", snapshot: snapshot(seq) }
        : { kind: "deltas", deltas: [] },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function harness() {
  let next = 0;
  const recovery = deferred<V4ConversationSubscribeResult>();
  const transport = {
    subscribe: async () => ({
      ack: { subscriptionId: `sub-${++next}`, mode: "snapshot", logEpoch: "epoch" },
    }),
    activate: () => {},
    resync: () => recovery.promise,
    unsubscribe: async () => {},
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
  } as unknown as ConversationTransport;
  const store = new ConversationProjectionStore(topic, transport);
  return { store, recovery, transport };
}

for (const outcome of ["completed", "rejected", "closed"] as const) {
  test(`worktree repair keeps its lease through a slow subscribe until ${outcome}`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { store, transport } = harness();
    t.after(() => store.close());
    const pending = deferred<V4ConversationSubscribeResult>();
    transport.subscribe = () => pending.promise;
    const connecting = store.connect();
    const release = t.mock.fn();
    const repair = waitForWorktreeRepair({
      store,
      sessionId: "workflow-parent",
      startedAt: 0,
      openKind: "cold",
      release,
    }).then(
      () => "completed",
      (error: Error) => error.message,
    );
    t.mock.timers.tick(PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs);
    await connecting;
    assert.equal(release.mock.callCount(), 0);
    assert.equal(store.getState().status, "connecting");
    if (outcome === "rejected") {
      pending.reject(new Error("fault.proto.sessionNotFound"));
      assert.equal(await repair, "fault.proto.sessionNotFound");
    } else if (outcome === "closed") {
      await store.close();
      pending.reject(new Error("disconnected"));
      assert.equal(await repair, "worktreeRepairDisconnected");
    } else {
      pending.resolve({ ack: { subscriptionId: "sub", logEpoch: "epoch", mode: "snapshot" } });
      await Promise.resolve();
      store.handleFrame(frame("sub", 1), { deliveryKind: "initial" });
      assert.equal(store.getState().status, "live");
      assert.equal(release.mock.callCount(), 0);
      const completed = frame("sub", 2);
      assert.equal(completed.payload.kind, "snapshot");
      completed.payload.snapshot.control.phase = "completedSuccess";
      store.handleFrame(completed);
      assert.equal(await repair, "completed");
    }
    assert.equal(release.mock.callCount(), 1);
  });
}

test("a reused Agent's cold initial snapshot is timed once after application", async (t) => {
  const { store, transport } = harness();
  t.after(() => store.close());
  const calls = t.mock.method(logger.lifecycle, "info", () => {});
  transport.subscribe = async () => ({
    ack: {
      subscriptionId: "sub-1",
      mode: "snapshot",
      logEpoch: "epoch",
      openTiming: { version: 1, cliProcessState: "reused", sessionRuntimeState: "cold" },
    },
  });
  await store.connect();
  store.handleFrame(frame("previous-sub", 1), { deliveryKind: "initial" });
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  store.handleFrame(frame("sub-1", 2), { deliveryKind: "recovery" });
  const ready = calls.mock.calls
    .map((call) => call.arguments[1])
    .filter(
      (fields): fields is Record<string, unknown> =>
        typeof fields === "object" &&
        fields !== null &&
        "event" in fields &&
        fields.event === "v4.conversation.store.cold_initial_applied",
    );
  assert.equal(ready.length, 1);
  const [applied] = ready;
  assert.ok(applied);
  assert.equal(applied.cliProcessState, "reused");
  assert.equal(typeof applied.ackToAppliedMs, "number");
});

test("close releases conversation content before unsubscribe settles and fences late frames", async () => {
  const { store, transport } = harness();
  const other = harness().store;
  const unsubscribed = Promise.withResolvers<void>();
  transport.unsubscribe = () => unsubscribed.promise;
  await store.connect();
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  await other.connect();
  other.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  let notifications = 0;
  store.subscribe(() => notifications++);
  const closing = store.close();
  assert.equal(store.getState().status, "closed");
  assert.equal(store.getState().snapshot, null);
  assert.deepEqual(store.getState().sessionPlans, []);
  assert.deepEqual(store.getState().optimisticCommands, []);
  assert.equal(notifications, 1, "existing consumers see the closed state once");
  store.handleFrame(frame("sub-1", 2), { deliveryKind: "online" });
  assert.equal(store.getState().snapshot, null);
  assert.equal(other.getState().snapshot?.seq, 1);
  unsubscribed.resolve();
  await closing;
  await store.close();
  await other.close();
});

for (const profile of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${profile}: ACK is not a current projection; initial and recovery are display-only syncing`, async (t) => {
    const { store, recovery } = harness();
    t.after(() => store.close());
    const published: { syncing: boolean | undefined; seq: number | undefined }[] = [];
    store.subscribe(() =>
      published.push({ syncing: store.getState().syncing, seq: store.getState().snapshot?.seq }),
    );
    await store.connect();
    assert.equal(store.getState().status, "live", "existing lifecycle is unchanged");
    assert.equal(store.getState().syncing, true, "ACK before initial cannot say current");
    store.handleFrame(frame("old-sub", 9), { deliveryKind: "initial" });
    assert.equal(store.getState().snapshot, null, "stale subscription remains fenced");
    store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
    assert.equal(store.getState().lastUpdateIsOnlineDelta, false);
    assert.equal(store.getState().syncing, false);
    const initial = store.getState().snapshot;
    store.handleFrame(frame("sub-1", 5, 4), { deliveryKind: "online" });
    assert.equal(store.getState().status, "live");
    assert.equal(
      store.getState().syncing,
      true,
      "same-sub gap keeps the old projection but marks it stale",
    );
    assert.equal(store.getState().snapshot, initial);
    recovery.resolve({
      ack: {
        subscriptionId: "sub-1",
        mode: profile === "desktop-continuous" ? "snapshot" : "resume",
        logEpoch: "epoch",
      },
    });
    await Promise.resolve();
    assert.equal(store.getState().syncing, true, "recovery ACK also waits for its frame");
    store.handleFrame(profile === "desktop-continuous" ? frame("sub-1", 5) : frame("sub-1", 5, 1), {
      deliveryKind: "recovery",
    });
    assert.equal(store.getState().syncing, false);
    assert.equal(store.getState().snapshot?.seq, 5);
    assert.equal(
      store.getState().lastUpdateIsOnlineDelta,
      false,
      "recovery completion is not a live trigger",
    );
    store.handleFrame(frame("sub-1", 6, 5), { deliveryKind: "online" });
    assert.equal(store.getState().lastUpdateIsOnlineDelta, true);
    store.handleFrame(frame("sub-1", 7), { deliveryKind: "online" });
    assert.equal(
      store.getState().lastUpdateIsOnlineDelta,
      false,
      "online overflow snapshots remain display-only",
    );
    assert.equal(
      store.getState().snapshot?.workflowRuns?.runs[0]?.nodes[0]?.activity?.observedAt,
      1_000,
    );
    const stable = store.getState();
    assert.equal(store.getState(), stable, "getSnapshot retains referential stability");
    assert.ok(published.some((entry) => entry.syncing === true && entry.seq === 1));
    assert.equal(published.at(-1)?.syncing, false, "private recovery completion notifies React");
    assert.ok(
      published.every((entry) => entry.seq !== undefined || entry.syncing !== false),
      "no transient current state before first frame",
    );
  });
}

test("recovery frame before ACK and aligned resume remain syncing until the existing flight completes", async (t) => {
  const { store, recovery } = harness();
  t.after(() => store.close());
  await store.connect();
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  store.recoverFromStaleAuthority();
  store.handleFrame(frame("sub-1", 1, 1), { deliveryKind: "recovery" });
  assert.equal(store.getState().syncing, true);
  recovery.resolve({ ack: { subscriptionId: "sub-1", mode: "resume", logEpoch: "epoch" } });
  await Promise.resolve();
  assert.equal(store.getState().syncing, false);
});

test("new subscribe ACK and old frames cannot temporarily revive historical activity", async (t) => {
  const { store } = harness();
  t.after(() => store.close());
  await store.connect();
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  const previous = store.getState().snapshot;
  const observed: boolean[] = [];
  store.subscribe(() => observed.push(store.getState().syncing === true));
  await store.connect();
  assert.equal(store.getState().snapshot, previous);
  assert.equal(store.getState().syncing, true);
  assert.ok(observed.every(Boolean));
  store.handleFrame(frame("sub-1", 9), { deliveryKind: "initial" });
  assert.equal(store.getState().snapshot, previous);
  store.handleFrame(frame("sub-2", 2), { deliveryKind: "initial" });
  assert.equal(store.getState().syncing, false);
});

test("recovery failure and close retain their existing stale statuses, not an active syncing flag", async () => {
  const { store, recovery } = harness();
  await store.connect();
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  store.recoverFromStaleAuthority();
  recovery.reject(new Error("fixture recovery failed"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(store.getState().status, "error");
  assert.equal(store.getState().syncing, false);
  store.handleFrame(frame("sub-1", 2));
  assert.equal(store.getState().status, "error", "other failure categories retain their status");
  await store.close();
  assert.equal(store.getState().status, "closed");
  assert.equal(store.getState().syncing, false);
});

for (const kind of ["delta", "snapshot", "snapshot-before-error"] as const) {
  test(`same-subscription ${kind} clears an incomplete projection recovery failure`, async (t) => {
    const { store, recovery } = harness();
    t.after(() => store.close());
    await store.connect();
    store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
    store.recoverFromStaleAuthority();
    if (kind === "snapshot-before-error") store.handleFrame(frame("sub-1", 3));
    recovery.reject(new Error("fault.history.incompleteProjection"));
    await Promise.resolve();
    await Promise.resolve();
    if (kind !== "snapshot-before-error") {
      assert.equal(store.getState().status, "error");
      store.handleFrame(frame("sub-0", 3));
      store.handleFrame(frame("sub-1", 1));
      store.handleFrame(frame("sub-1", 1, 1));
      assert.equal(store.getState().status, "error", "stale frames cannot heal the subscription");
      store.handleFrame(kind === "delta" ? frame("sub-1", 2, 1) : frame("sub-1", 3));
    }
    assert.equal(store.getState().status, "live");
    assert.equal(store.getState().lastError, null);
    assert.equal(store.getState().syncing, false);
    assert.equal(store.getState().subscriptionId, "sub-1");
  });
}

test("a newer online snapshot followed by a gap keeps syncing through the next recovery", async (t) => {
  const { store, recovery, transport } = harness();
  t.after(() => store.close());
  const next = deferred<V4ConversationSubscribeResult>();
  let attempts = 0;
  transport.resync = () => (++attempts === 1 ? recovery.promise : next.promise);
  await store.connect();
  store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });
  store.recoverFromStaleAuthority();
  store.handleFrame(frame("sub-1", 3));
  store.handleFrame(frame("sub-1", 5, 4));
  const syncing: boolean[] = [];
  store.subscribe(() => syncing.push(store.getState().syncing === true));
  recovery.reject(new Error("fault.history.incompleteProjection"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(attempts, 2);
  assert.equal(store.getState().syncing, true);
  assert.ok(syncing.every(Boolean));
  store.handleFrame(frame("sub-1", 5), { deliveryKind: "recovery" });
  next.resolve({ ack: { subscriptionId: "sub-1", mode: "snapshot", logEpoch: "epoch" } });
  await Promise.resolve();
  assert.equal(store.getState().syncing, false);
});

for (const profile of ["desktop-continuous", "web-remote-replayable"] as const) {
  for (const outcome of ["error", "cancelled"] as const) {
    test(`${profile}: pre-TurnStarted ${outcome} settles optimistic sendText without triggering 2s recovery`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const { store, transport } = harness();
      t.after(() => store.close());
      let resyncCalls = 0;
      transport.resync = async () => {
        resyncCalls += 1;
        return { ack: { subscriptionId: "sub-1", mode: "snapshot", logEpoch: "epoch" } };
      };
      await store.connect();
      store.handleFrame(frame("sub-1", 1), { deliveryKind: "initial" });

      const commandId = `cmd-${profile}-${outcome}`;
      store.markCommandPending({ commandId, type: "sendText", issuedAt: 100 });
      store.expectAcceptedInputProjection(commandId);

      const base = snapshot(2);
      const terminalControl =
        outcome === "error"
          ? {
              ...base.control,
              phase: "error" as const,
              sessionEnded: false,
              canStop: false,
              stopState: "idle" as const,
              lastSettledInputCommandId: commandId,
              lastError: {
                code: "fault.runtime.unknown",
                message: "Git checkout changed from main to feat/rebrand",
                recoverable: true,
                at: 2_000,
                source: "runtime" as const,
                sourceCommandId: commandId,
              },
            }
          : {
              ...base.control,
              phase: "completedInterrupted" as const,
              sessionEnded: true,
              canStop: false,
              stopState: "idle" as const,
              lastSettledInputCommandId: commandId,
              lastError: null,
            };

      const deliveryFrame: ConversationTopicFrame =
        profile === "desktop-continuous"
          ? {
              topic,
              subscriptionId: "sub-1",
              fromSeq: 1,
              toSeq: 2,
              sentAt: 6_000,
              payload: {
                kind: "deltas",
                deltas: [{ op: "state.updated", patch: { control: terminalControl } }],
              },
            }
          : {
              topic,
              subscriptionId: "sub-1",
              fromSeq: 0,
              toSeq: 2,
              sentAt: 6_000,
              payload: {
                kind: "snapshot",
                snapshot: { ...base, control: terminalControl },
              },
            };

      store.handleFrame(deliveryFrame, {
        deliveryKind: profile === "desktop-continuous" ? "online" : "recovery",
      });
      assert.deepEqual(store.getState().optimisticCommands, []);
      assert.equal(resolveTerminalFailedSendCommandId(store.getState().snapshot), commandId);

      // 超过 2 秒宽限期后仍不应触发静默投影 recovery
      t.mock.timers.tick(3_000);
      assert.equal(resyncCalls, 0);
    });
  }
}

test("pendingCommandRegistry.reconcileSnapshot settles pre-TurnStarted failed/cancelled commands via terminal control", () => {
  const sessionId = "workflow-parent";
  const commandId = "cmd-pending-pre-turn-err";
  const envelope = {
    commandId,
    clientId: "desktop-test",
    sessionId,
    type: "sendText" as const,
    issuedAt: 100,
    payload: { text: "hello" },
  };
  pendingCommandRegistry.record(envelope);
  pendingCommandRegistry.applyAck(envelope, {
    commandId,
    status: "accepted",
    revisionAtDecision: 1,
  });
  assert.equal(pendingCommandRegistry.list(sessionId).length, 1);

  const base = snapshot(2);
  pendingCommandRegistry.reconcileSnapshot({
    ...base,
    control: {
      ...base.control,
      phase: "error",
      lastSettledInputCommandId: commandId,
      lastError: {
        code: "fault.runtime.unknown",
        message: "Git checkout changed",
        recoverable: true,
        at: 200,
        source: "runtime",
        sourceCommandId: commandId,
      },
    },
  });
  assert.deepEqual(pendingCommandRegistry.list(sessionId), []);
});

test("keepWarm immediately trims oversized row window once the last optimistic command settles", async (t) => {
  const { store } = harness();
  t.after(() => store.close());
  await store.connect();

  const rows: ConversationSnapshot["rows"]["window"] = [];
  for (let turn = 1; turn <= 100; turn += 1) {
    const turnId = `turn-${turn}`;
    const baseRowId = (turn - 1) * 2 + 1;
    rows.push(
      {
        rowId: baseRowId,
        createdAt: turn * 10,
        createdAtSeq: baseRowId,
        turnId,
        entityId: turnId,
        kind: "turnHeader",
        origin: "userInput",
        executionKind: "agent",
        state: "completedSuccess",
        startedAt: turn * 10,
      },
      {
        rowId: baseRowId + 1,
        createdAt: turn * 10 + 1,
        createdAtSeq: baseRowId + 1,
        turnId,
        entityId: `user-${turnId}`,
        kind: "userInput",
        origin: "realUser",
        text: `q-${turn}`,
      },
    );
  }
  const large = snapshot(1);
  store.handleFrame(
    {
      topic,
      subscriptionId: "sub-1",
      fromSeq: 0,
      toSeq: 1,
      sentAt: 5_000,
      payload: {
        kind: "snapshot",
        snapshot: {
          ...large,
          rows: { window: rows, totalCount: rows.length, firstRowId: 1 },
        },
      },
    },
    { deliveryKind: "initial" },
  );

  // 发送后立刻切走进入 keepWarm：有在途 optimisticCommand 时暂不裁剪
  store.markCommandPending({ commandId: "cmd-keepwarm-fail", type: "sendText", issuedAt: 100 });
  store.setViewDemand(false);
  assert.equal(store.getState().snapshot?.rows.window.length, 200);

  // 准备期 TurnError 收口最后一条 optimisticCommand 后，keepWarm 立即补裁回 <= 180（目标 ~120 行）
  store.handleFrame(
    {
      topic,
      subscriptionId: "sub-1",
      fromSeq: 1,
      toSeq: 2,
      sentAt: 5_500,
      payload: {
        kind: "deltas",
        deltas: [
          {
            op: "state.updated",
            patch: {
              control: {
                ...large.control,
                phase: "error",
                canStop: false,
                stopState: "idle",
                lastSettledInputCommandId: "cmd-keepwarm-fail",
                lastError: {
                  code: "fault.runtime.unknown",
                  message: "Git checkout changed",
                  recoverable: true,
                  at: 5_500,
                  source: "runtime",
                  sourceCommandId: "cmd-keepwarm-fail",
                },
              },
            },
          },
        ],
      },
    },
    { deliveryKind: "online" },
  );
  assert.deepEqual(store.getState().optimisticCommands, []);
  assert.ok(
    (store.getState().snapshot?.rows.window.length ?? 999) <= 130,
    `expected keepWarm trim to ~120 rows, got ${store.getState().snapshot?.rows.window.length}`,
  );
});
