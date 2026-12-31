import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import type { RoutedTopicWireFrame } from "@lcode/shared/lcode-protocol-v4";
import { ConversationV4Gateway, type V4GatewayHost } from "./v4-gateway.js";

function titleEvent(sequenceNumber: number, sessionId = "session-one"): SessionEvent {
  return {
    id: `event-${sequenceNumber}`,
    type: SessionEventType.SessionTitleUpdated,
    sessionId,
    traceId: "trace-one",
    timestamp: new Date(1_000 + sequenceNumber),
    sequenceNumber,
    payload: { title: `Title ${sequenceNumber}` },
  } as SessionEvent;
}

function resumedEvent(sequenceNumber: number, sessionId = "session-one"): SessionEvent {
  return {
    id: `resumed-${sequenceNumber}`,
    type: SessionEventType.SessionResumed,
    sessionId,
    traceId: "trace-resume",
    timestamp: new Date(2_000 + sequenceNumber),
    sequenceNumber,
    payload: { checkpointVersion: 1 },
  } as SessionEvent;
}

function createFixture(overrides: Partial<V4GatewayHost> = {}) {
  const wires: RoutedTopicWireFrame[] = [];
  let epochSeq = 0;
  const gateway = new ConversationV4Gateway(
    {
      sessionExists: () => false,
      emitWireFrame: (wire) => wires.push(wire),
      executeCommand: async () => undefined,
      ...overrides,
    },
    { now: () => 1_000, createLogEpoch: () => `epoch-${++epochSeq}` },
  );
  return { gateway, wires };
}

const coldSend = {
  commandId: "send",
  clientId: "client-1",
  sessionId: "session-one",
  issuedAt: 1_100,
  type: "sendText",
  payload: { text: "draft" },
};
const coldAdopt = { ...coldSend, commandId: "adopt", type: "adoptSourceCheckout", payload: {} };

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: rejected cold send preserves checkout codes and explicit adoption stays cold`, async (t) => {
    let active = false;
    let resumeCalls = 0;
    let code: string | undefined;
    const executed: string[] = [];
    const { gateway } = createFixture({
      sessionExists: () => active,
      observeColdSessionForRead: async () => ({ status: "deferred" }),
      loadPersistedEvents: async () => ({
        events: [titleEvent(1)],
        synthesized: true,
        sourceEventSeq: 0,
      }),
      resumePersistedSession: async (id) => {
        resumeCalls++;
        if (code) {
          gateway.rollbackFailedSessionResume(id);
          throw Object.assign(new Error("checkout probe failed"), { code });
        }
        active = true;
        gateway.ingest(id, resumedEvent(5, id));
        return { status: "resumed" };
      },
      executeCommand: async (envelope, admission) => {
        if (envelope.type === "adoptSourceCheckout") {
          assert.equal(admission?.deferredCheckout?.isCurrent(), true);
          assert.equal(admission?.deferredCheckout?.workspace?.workspaceIdentity, "ws-1");
          assert.equal(active, false);
          code = undefined;
        }
        executed.push(envelope.commandId);
        return undefined;
      },
    });
    t.after(() => gateway.dispose());
    assert.equal(
      (await gateway.handleCommand({ ...coldAdopt, commandId: "no-sub" })).status,
      "rejected",
    );
    await gateway.subscribe({
      topic: "conversation/session-one",
      connectionId: "conn-1",
      clientMode,
      workspace: { workspacePath: "/repo", workspaceIdentity: "ws-1", workspaceKey: "ws-1" },
    });
    for (code of [
      "OTHER",
      "SOURCE_CHECKOUT_UNAVAILABLE",
      "SOURCE_CHECKOUT_MISSING",
      "SOURCE_CHECKOUT_CHANGED",
    ]) {
      const ack = await gateway.handleCommand({ ...coldSend, commandId: code });
      assert.equal(ack.status, "rejected");
      assert.equal(ack.reasonCode, code === "OTHER" ? "fault.subscribe.resumeFailed" : code);
      assert.match(ack.message ?? "", /checkout probe failed/);
    }
    assert.deepEqual(executed, []);
    const acks = await Promise.all([
      gateway.handleCommand(coldAdopt),
      gateway.handleCommand(coldAdopt),
    ]);
    assert.deepEqual(acks.map((ack) => ack.status).sort(), ["accepted", "duplicate"]);
    assert.deepEqual(executed, ["adopt"]);
    assert.equal(resumeCalls, 4);
    assert.equal(active, false);
    assert.equal((await gateway.handleCommand(coldSend)).status, "accepted");
    assert.deepEqual(executed, ["adopt", "send"]);
    assert.equal(resumeCalls, 5);
  });
}

test("a send joining an in-flight READY receives the checkout rejection as an ACK", async (t) => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { gateway } = createFixture({
    observeColdSessionForRead: async () => ({ status: "deferred" }),
    loadPersistedEvents: async () => ({
      events: [titleEvent(1)],
      synthesized: true,
      sourceEventSeq: 0,
    }),
    resumePersistedSession: async () => {
      entered.resolve();
      await release.promise;
      throw Object.assign(new Error("probe"), { code: "SOURCE_CHECKOUT_CHANGED" });
    },
  });
  t.after(() => gateway.dispose());
  await gateway.subscribe({
    topic: "conversation/session-one",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  const ready = gateway.ensureSessionActivated("session-one");
  await entered.promise;
  const ack = gateway.handleCommand(coldSend);
  release.resolve();
  await assert.rejects(ready, /probe/);
  assert.equal((await ack).reasonCode, "SOURCE_CHECKOUT_CHANGED");
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: cold history rejects stale questions without activating until the first regular command`, async (t) => {
    let active = false;
    let resumeCalls = 0;
    let loadCalls = 0;
    const executedCommands: string[] = [];

    const { gateway, wires } = createFixture({
      sessionExists: () => active,
      observeColdSessionForRead: async () => ({ status: "deferred" }),
      loadPersistedEvents: async () => {
        loadCalls += 1;
        return { events: [titleEvent(1)], synthesized: true, sourceEventSeq: 0 };
      },
      resumePersistedSession: async (sessionId) => {
        resumeCalls += 1;
        active = true;
        // 模拟真实 resumeFromStore：发出 SessionResumed 事件，测试 sequence 对齐且不触发整窗重物化或快照闪烁。
        gateway.ingest(sessionId, resumedEvent(5, sessionId));
        return { status: "resumed" };
      },
      executeCommand: async (envelope) => {
        assert.equal(active, true, "command must execute only after runtime activation");
        executedCommands.push(envelope.commandId);
        return undefined;
      },
    });
    t.after(() => gateway.dispose());

    const sub1 = await gateway.subscribe({
      topic: "conversation/session-one",
      connectionId: "conn-1",
      clientMode,
    });
    assert.equal(resumeCalls, 0);
    assert.equal(loadCalls, 1);
    assert.equal(sub1.ack.openTiming?.cliResumeMs, 0);
    assert.equal(sub1.ack.openTiming?.sessionRuntimeState, "cold");
    assert.equal(sub1.initialFrame?.payload.kind, "snapshot");
    const initialSnapshot = sub1.initialFrame.payload.snapshot;
    assert.equal(initialSnapshot.meta.title, "Title 1");

    // 第二次订阅同一延迟会话应直接复用已水合投影（warm），既不重读也不激活 runtime。
    const sub2 = await gateway.subscribe({
      topic: "conversation/session-one",
      connectionId: "conn-2",
      clientMode,
    });
    assert.equal(resumeCalls, 0);
    assert.equal(loadCalls, 1);
    assert.equal(sub2.ack.openTiming?.sessionRuntimeState, "warm");

    const stale = await gateway.handleCommand({
      commandId: "answer-old-question",
      clientId: "client-1",
      sessionId: "session-one",
      type: "resolveWorkflowQuestion",
      payload: { runId: "old-run", qid: "old-question", answer: "yes" },
      issuedAt: 1_000,
    });
    assert.equal(resumeCalls, 0, "a persisted question cannot wake its previous actor");
    assert.deepEqual(executedCommands, []);
    assert.equal(stale.status, "rejected");
    assert.equal(stale.reasonCode, "proto.sessionNotFound");

    const wiresBeforeCommand = wires.length;
    // 并发两条写命令必须共享单飞 READY，只激活一次且保留原 revision / logEpoch。
    const [ack1, ack2] = await Promise.all([
      gateway.handleCommand({
        commandId: "cmd-1",
        clientId: "client-1",
        sessionId: "session-one",
        type: "sendText",
        issuedAt: 1_000,
        payload: { text: "hello" },
      }),
      gateway.handleCommand({
        commandId: "cmd-2",
        clientId: "client-1",
        sessionId: "session-one",
        type: "switchCollaborationMode",
        baseRevision: initialSnapshot.revision,
        issuedAt: 1_001,
        payload: { mode: "plan" },
      }),
    ]);

    assert.equal(resumeCalls, 1);
    assert.equal(loadCalls, 1, "unchanged transcript must reuse deferred hydrated publisher");
    assert.equal(ack1.status, "accepted");
    assert.equal(ack2.status, "accepted");
    assert.deepEqual(executedCommands.sort(), ["cmd-1", "cmd-2"]);
    assert.equal(
      wires.length,
      wiresBeforeCommand,
      "activation reuse must not push snapshot/resync flash frames",
    );
    const subAfter = await gateway.subscribe({
      topic: "conversation/session-one",
      connectionId: "conn-after",
      clientMode,
    });
    assert.equal(subAfter.initialFrame?.payload.kind, "snapshot");
    const snapAfter = subAfter.initialFrame.payload.snapshot;
    assert.equal(snapAfter.logEpoch, initialSnapshot.logEpoch);
    assert.equal(snapAfter.revision, initialSnapshot.revision);
  });
}

test("Read-First deferred activation reloads projection when resume reports persistedMessagesReloadRequired", async (t) => {
  let active = false;
  let loadCalls = 0;
  const { gateway } = createFixture({
    sessionExists: () => active,
    observeColdSessionForRead: async () => ({ status: "deferred" }),
    loadPersistedEvents: async () => {
      loadCalls += 1;
      return { events: [titleEvent(loadCalls)], synthesized: true, sourceEventSeq: 0 };
    },
    resumePersistedSession: async () => {
      active = true;
      return { status: "resumed", persistedMessagesReloadRequired: true };
    },
  });
  t.after(() => gateway.dispose());

  const sub = await gateway.subscribe({
    topic: "conversation/session-one",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  assert.equal(sub.initialFrame?.payload.kind, "snapshot");
  assert.equal(sub.initialFrame.payload.snapshot.meta.title, "Title 1");

  const ack = await gateway.handleCommand({
    commandId: "cmd-reload",
    clientId: "client-1",
    sessionId: "session-one",
    type: "sendText",
    issuedAt: 1_000,
    payload: { text: "hi" },
  });
  assert.equal(ack.status, "accepted");
  assert.equal(loadCalls, 2);
  const subAfter = await gateway.subscribe({
    topic: "conversation/session-one",
    connectionId: "conn-after",
    clientMode: "desktop-continuous",
  });
  assert.equal(subAfter.initialFrame?.payload.kind, "snapshot");
  assert.equal(subAfter.initialFrame.payload.snapshot.meta.title, "Title 2");
});

test("Read-First deferred session does not activate on duplicate sendText receipt", async (t) => {
  let resumeCalls = 0;
  const { gateway } = createFixture({
    observeColdSessionForRead: async () => ({ status: "deferred" }),
    loadPersistedEvents: async () => ({ events: [titleEvent(1)], synthesized: true }),
    lookupTranscriptCommand: async ({ commandId }) =>
      commandId === "dup-cmd"
        ? { commandId: "dup-cmd", status: "accepted", revisionAtDecision: 1 }
        : null,
    resumePersistedSession: async () => {
      resumeCalls += 1;
      return { status: "resumed" };
    },
  });
  t.after(() => gateway.dispose());

  await gateway.subscribe({
    topic: "conversation/session-one",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  const ack = await gateway.handleCommand({
    commandId: "dup-cmd",
    clientId: "client-1",
    sessionId: "session-one",
    type: "sendText",
    issuedAt: 1_000,
    payload: { text: "already sent" },
  });
  assert.equal(ack.status, "duplicate");
  assert.equal(resumeCalls, 0);
});

test("Read-First deferred session activates transparently on attachmentBegin", async (t) => {
  let active = false;
  let resumeCalls = 0;
  let loadCalls = 0;
  const { gateway } = createFixture({
    sessionExists: () => active,
    observeColdSessionForRead: async () => ({ status: "deferred" }),
    loadPersistedEvents: async () => {
      loadCalls += 1;
      return { events: [titleEvent(1)], synthesized: true };
    },
    resumePersistedSession: async () => {
      resumeCalls += 1;
      active = true;
      return { status: "resumed" };
    },
    putSessionAttachment: async () => ({ ref: "att-1" }),
  });
  t.after(() => gateway.dispose());

  await gateway.subscribe({
    topic: "conversation/session-one",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  assert.equal(resumeCalls, 0);

  const begun = await gateway.attachmentBegin({
    connectionId: "conn-1",
    uploadId: "upload-1",
    sessionId: "session-one",
    fileName: "sample.png",
    mime: "image/png",
    totalBytes: 128,
    totalChunks: 1,
    checksum: `sha256:${"a".repeat(64)}`,
  });
  assert.equal(begun.state, "staging");
  assert.equal(resumeCalls, 1);
  assert.equal(loadCalls, 1);
});

test("Read-First precheck honors notFound, observed, and requiresActivation outcomes", async (t) => {
  let mode: "notFound" | "observed" | "requiresActivation" = "notFound";
  let resumeCalls = 0;
  const { gateway } = createFixture({
    observeColdSessionForRead: async () => ({ status: mode }),
    loadPersistedEvents: async () => ({ events: [titleEvent(1)], synthesized: true }),
    resumePersistedSession: async () => {
      resumeCalls += 1;
      return { status: "observed", worktreeRecoveryRequired: "Missing checkout" };
    },
  });
  t.after(() => gateway.dispose());

  await assert.rejects(
    gateway.subscribe({
      topic: "conversation/missing",
      connectionId: "conn-1",
      clientMode: "desktop-continuous",
    }),
    /fault\.subscribe\.sessionNotFound/,
  );

  mode = "observed";
  const observedSub = await gateway.subscribe({
    topic: "conversation/child-1",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  assert.equal(observedSub.initialFrame?.payload.kind, "snapshot");
  assert.equal(resumeCalls, 0);

  mode = "requiresActivation";
  const blockedSub = await gateway.subscribe({
    topic: "conversation/worktree-1",
    connectionId: "conn-1",
    clientMode: "desktop-continuous",
  });
  assert.equal(resumeCalls, 1);
  assert.equal(blockedSub.initialFrame?.payload.kind, "snapshot");
  assert.equal(
    blockedSub.initialFrame.payload.snapshot.worktreeRecoveryRequired,
    "Missing checkout",
  );
});

test("debounced background prewarm activates desktop-continuous only, honors unsubscribe cancellation, and skips web-remote-replayable", async (t) => {
  let activeSession: string | null = null;
  let resumeCalls = 0;
  let leaseAcquires = 0;
  let leaseReleases = 0;
  const wires: RoutedTopicWireFrame[] = [];
  let resumeDoneResolve: (() => void) | null = null;
  const resumeDone = new Promise<void>((resolve) => {
    resumeDoneResolve = resolve;
  });

  const gateway = new ConversationV4Gateway(
    {
      sessionExists: (id) => activeSession === id,
      observeColdSessionForRead: async () => ({ status: "deferred" }),
      loadPersistedEvents: async () => ({
        events: [titleEvent(1)],
        synthesized: true,
        sourceEventSeq: 0,
      }),
      acquireBackgroundActivationLease: async () => {
        leaseAcquires += 1;
        return () => {
          leaseReleases += 1;
          resumeDoneResolve?.();
        };
      },
      resumePersistedSession: async (sessionId) => {
        resumeCalls += 1;
        activeSession = sessionId;
        return { status: "resumed" };
      },
      emitWireFrame: (wire) => wires.push(wire),
      executeCommand: async () => undefined,
    },
    { deferredPrewarmDelayMs: 25 },
  );
  t.after(() => gateway.dispose());

  // 1. web-remote-replayable must never schedule background prewarm.
  await gateway.subscribe({
    topic: "conversation/mobile-sess",
    connectionId: "conn-mobile",
    clientMode: "web-remote-replayable",
  });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(resumeCalls, 0);

  // 2. desktop-continuous unsubscribed before delay must cancel timer without resuming.
  const transientSub = await gateway.subscribe({
    topic: "conversation/transient-sess",
    connectionId: "conn-transient",
    clientMode: "desktop-continuous",
  });
  gateway.unsubscribe({
    topic: "conversation/transient-sess",
    subscriptionId: transientSub.ack.subscriptionId,
    connectionId: "conn-transient",
  });
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(resumeCalls, 0);

  // 3. desktop-continuous remaining subscribed warms runtime in background without snapshot flash.
  await gateway.subscribe({
    topic: "conversation/active-desktop",
    connectionId: "conn-desktop",
    clientMode: "desktop-continuous",
  });
  const wiresAfterSubscribe = wires.length;
  await resumeDone;
  assert.equal(resumeCalls, 1);
  assert.equal(leaseAcquires, 1);
  assert.equal(leaseReleases, 1);
  assert.equal(activeSession, "active-desktop");
  assert.equal(wires.length, wiresAfterSubscribe);
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: failed prewarm or cold resume preserves Read-First deferred state instead of returning proto.sessionNotFound`, async (t) => {
    let active = false;
    let shouldFailResume = true;
    let resumeCalls = 0;
    const wires: RoutedTopicWireFrame[] = [];
    let prewarmFinishedResolve: (() => void) | null = null;
    const prewarmFinished = new Promise<void>((resolve) => {
      prewarmFinishedResolve = resolve;
    });

    const gateway = new ConversationV4Gateway(
      {
        sessionExists: () => active,
        getSessionWorkspaceId: () => "ws-1",
        getSessionIndexMeta: () => ({ createdAt: 100, lastActivityAt: 200 }),
        listWorkspaceSessionIds: () => ["session-recover"],
        observeColdSessionForRead: async () => ({ status: "deferred" }),
        loadPersistedEvents: async () => ({
          events: [titleEvent(1, "session-recover")],
          synthesized: true,
          sourceEventSeq: 0,
        }),
        acquireBackgroundActivationLease: async () => () => {
          prewarmFinishedResolve?.();
        },
        resumePersistedSession: async (sessionId) => {
          resumeCalls += 1;
          if (shouldFailResume) {
            // 模拟 materializeSessionForResume 失败时的回滚调用
            gateway.rollbackFailedSessionResume(sessionId);
            throw new Error("Project Memory sidecar belongs to a different registered root");
          }
          active = true;
          gateway.ingest(sessionId, resumedEvent(5, sessionId));
          return { status: "resumed" };
        },
        emitWireFrame: (wire) => wires.push(wire),
        executeCommand: async () => undefined,
      },
      { deferredPrewarmDelayMs: clientMode === "desktop-continuous" ? 15 : undefined },
    );
    t.after(() => gateway.dispose());

    await gateway.subscribeSessionsIndex({
      topic: "sessions-index/ws-1",
      connectionId: "conn-idx",
      clientMode,
    });
    const sub = await gateway.subscribe({
      topic: "conversation/session-recover",
      connectionId: "conn-conv",
      clientMode,
    });
    assert.equal(sub.initialFrame?.payload.kind, "snapshot");

    if (clientMode === "desktop-continuous") {
      await prewarmFinished;
      assert.equal(resumeCalls, 1);
    }

    // 1. 失败回滚不得向 sessions-index 误推 session.removed
    const indexRemovedFrames = wires.filter(
      (wire) =>
        wire.topic === "sessions-index/ws-1" && JSON.stringify(wire).includes("session.removed"),
    );
    assert.equal(indexRemovedFrames.length, 0);

    // 2. 故障未排除前发送命令必须返回结构化 resumeFailed，绝不能退化为 proto.sessionNotFound
    const failedAck = await gateway.handleCommand({
      commandId: "cmd-while-broken",
      clientId: "client-1",
      sessionId: "session-recover",
      type: "sendText",
      issuedAt: 1_100,
      payload: { text: "hello while broken" },
    });
    assert.equal(failedAck.status, "rejected");
    assert.notEqual(failedAck.reasonCode, "proto.sessionNotFound");
    assert.equal(failedAck.reasonCode, "fault.subscribe.resumeFailed");

    // 3. 底层故障消除后，同一已打开订阅可直接激活并接受命令
    shouldFailResume = false;
    const recoveredAck = await gateway.handleCommand({
      commandId: "cmd-after-fix",
      clientId: "client-1",
      sessionId: "session-recover",
      type: "sendText",
      issuedAt: 1_200,
      payload: { text: "hello after fix" },
    });
    assert.equal(recoveredAck.status, "accepted");
    assert.equal(active, true);
  });
}
