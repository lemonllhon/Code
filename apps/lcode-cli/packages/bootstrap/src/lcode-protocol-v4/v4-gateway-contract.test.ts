import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import type { RoutedTopicWireFrame } from "@lcode/shared/lcode-protocol-v4";
import { ConversationV4Gateway, type V4GatewayHost } from "./v4-gateway.js";

function event(sequenceNumber: number, sessionId = "session-one"): SessionEvent {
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

function fixture(overrides: Partial<V4GatewayHost> = {}) {
  const wires: RoutedTopicWireFrame[] = [];
  const gateway = new ConversationV4Gateway(
    {
      sessionExists: () => true,
      emitWireFrame: (wire) => wires.push(wire),
      executeCommand: async () => undefined,
      ...overrides,
    },
    { now: () => 1_000, createLogEpoch: () => "epoch-one" },
  );
  return { gateway, wires };
}

const subscribeParams = {
  topic: "conversation/session-one",
  connectionId: "connection-one",
  clientMode: "desktop-continuous",
};

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: blocked workset opens history, guards commands, and retries explicitly`, async (t) => {
    const workspace = { workspacePath: "/fixture", workspaceKey: "/fixture" };
    let available = false;
    let active = false;
    let attempts = 0;
    const { gateway } = fixture({
      sessionExists: () => active,
      validateConversationReadScope: async (_id, target) => {
        if (target.workspacePath !== workspace.workspacePath) throw new Error("workspaceMismatch");
      },
      loadPersistedEvents: async () => ({ events: [event(1)], synthesized: true }),
      resumePersistedSession: async () => {
        attempts++;
        if (!available)
          return {
            status: "observed",
            worktreeRecoveryRequired: "The member checkout is missing.",
          };
        active = true;
        return { status: "resumed" };
      },
    });
    t.after(() => gateway.dispose());
    const params = { ...subscribeParams, clientMode, workspace };
    const reply = await gateway.subscribe(params);
    assert.equal(reply.initialFrame?.payload.kind, "snapshot");
    const { snapshot } = reply.initialFrame.payload;
    assert.equal(snapshot.worktreeRecoveryRequired, "The member checkout is missing.");
    assert.equal(snapshot.meta.title, "Title 1");
    await assert.rejects(
      gateway.subscribe({
        ...params,
        workspace: { workspacePath: "/other", workspaceKey: "/other" },
      }),
      /workspaceMismatch/,
    );
    const blocked = await gateway.handleCommand({
      commandId: "blocked",
      clientId: "fixture",
      sessionId: "session-one",
      type: "sendText",
      issuedAt: 1_000,
      payload: { text: "continue" },
    });
    assert.equal(blocked.reasonCode, "guard.worktreeRecoveryRequired");
    available = true;
    await gateway.subscribe({ ...params, connectionId: "passive" });
    assert.equal(attempts, 1);
    const restored = await gateway.subscribe({
      ...params,
      connectionId: "retry",
      retryWorkflowExecution: true,
    });
    assert.equal(restored.initialFrame?.payload.kind, "snapshot");
    assert.equal(restored.initialFrame.payload.snapshot.worktreeRecoveryRequired, undefined);
    assert.equal(attempts, 2);
  });

  test(`${clientMode}: history is readable before one explicit scoped send activates it`, async () => {
    const workspace = { workspacePath: "/fixture", workspaceKey: "fixture" };
    const modelSelection = { providerId: "demo-api", modelId: "demo" };
    const promptInstruction = {
      planId: "review",
      promptId: "review-body",
      title: "Review",
      promptTitle: "Review",
      version: 2,
      content: "Check focused tests.",
      selection: modelSelection,
    };
    let active = false;
    let resumeCount = 0;
    let executionCount = 0;
    const { gateway } = fixture({
      sessionExists: () => active,
      validateConversationReadScope: async (_sessionId, target) => {
        if (target.workspaceKey !== workspace.workspaceKey) throw new Error("workspaceMismatch");
      },
      loadPersistedEvents: async () => ({ events: [event(1)], synthesized: true }),
      lookupTranscriptCommand: async ({ commandId }) =>
        commandId === "already-accepted"
          ? { commandId, status: "accepted", revisionAtDecision: 1 }
          : null,
      resumePersistedSession: async (_sessionId, _thoughtLevel, target) => {
        assert.deepEqual(target, workspace);
        resumeCount++;
        active = true;
        return { status: "resumed" };
      },
      executeCommand: async (envelope) => {
        assert.equal(active, true);
        assert.equal(envelope.type, "sendText");
        assert.deepEqual(envelope.payload, { text: "Continue", modelSelection, promptInstruction });
        executionCount++;
        return undefined;
      },
    });
    await gateway.rowsRange({ sessionId: "session-one", clientMode, limit: 10 });
    assert.equal(resumeCount, 0);
    const command = {
      commandId: "cold-send",
      clientId: "fixture-client",
      sessionId: "session-one",
      type: "sendText",
      payload: { text: "Continue", modelSelection, promptInstruction },
      issuedAt: 1_000,
    };
    const wrongWorkspace = await gateway.handleCommand({
      ...command,
      activationWorkspace: { ...workspace, workspaceKey: "other" },
    });
    assert.equal(wrongWorkspace.status, "rejected");
    assert.equal(resumeCount, 0);
    const alreadyAccepted = await gateway.handleCommand({
      ...command,
      commandId: "already-accepted",
      activationWorkspace: workspace,
    });
    assert.equal(alreadyAccepted.status, "duplicate");
    assert.equal(resumeCount, 0);
    const results = await Promise.all(
      [1, 2].map(() => gateway.handleCommand({ ...command, activationWorkspace: workspace })),
    );
    assert.deepEqual(results.map(({ status }) => status).sort(), ["accepted", "duplicate"]);
    assert.equal(resumeCount, 1);
    assert.equal(executionCount, 1);
    gateway.dispose();
  });

  test(`${clientMode}: a failed scoped send grants only explicit checkout adoption without a subscription`, async (t) => {
    const workspace = {
      workspacePath: "/fixture",
      workspaceKey: "fixture",
      remoteSessionId: "remote-1",
    };
    const command = { sessionId: "session-one", clientId: "fixture-client", issuedAt: 1_000 };
    const send = { ...command, type: "sendText", payload: { text: "Continue" } };
    const adopt = { ...command, type: "adoptSourceCheckout", payload: {} };
    let active = false;
    let code: string | undefined = "SOURCE_CHECKOUT_CHANGED";
    let eligible = true;
    let attempts = 0;
    let preflights = 0;
    let loads = 0;
    const executed: string[] = [];
    const { gateway } = fixture({
      sessionExists: () => active,
      validateConversationReadScope: async (_id, target, strict) => {
        if (!strict || target.remoteSessionId !== workspace.remoteSessionId)
          throw new Error("remoteSessionMismatch");
      },
      observeColdSessionForRead: async (_id, target) => {
        assert.deepEqual(target, workspace);
        preflights++;
        return eligible ? { status: "deferred" } : { status: "requiresActivation" };
      },
      loadPersistedEvents: async () => {
        loads++;
        return { events: [event(1)], synthesized: true, sourceEventSeq: 0 };
      },
      lookupTranscriptCommand: async ({ commandId }) =>
        commandId === "settled" ? { commandId, status: "accepted", revisionAtDecision: 1 } : null,
      resumePersistedSession: async (sessionId) => {
        attempts++;
        if (code) {
          gateway.rollbackFailedSessionResume(sessionId);
          throw Object.assign(new Error("probe"), { code });
        }
        active = true;
        return { status: "resumed" };
      },
      executeCommand: async (envelope, admission) => {
        executed.push(envelope.commandId);
        if (envelope.type === "adoptSourceCheckout") {
          assert.deepEqual(admission?.deferredCheckout?.workspace, workspace);
          assert.equal(admission?.deferredCheckout?.isCurrent(), true);
          assert.equal(active, false);
          code = undefined;
        }
        return undefined;
      },
    });
    t.after(() => gateway.dispose());
    const scoped = (commandId: string) =>
      gateway.handleCommand({ ...send, commandId, activationWorkspace: workspace });
    const confirm = (commandId: string) => gateway.handleCommand({ ...adopt, commandId });
    await gateway.rowsRange({ sessionId: command.sessionId, clientMode, limit: 10 });
    assert.equal((await confirm("read-only")).reasonCode, "proto.sessionNotFound");
    assert.equal(
      (
        await gateway.handleCommand({
          ...send,
          commandId: "wrong",
          activationWorkspace: { ...workspace, remoteSessionId: "other" },
        })
      ).status,
      "rejected",
    );
    assert.equal((await scoped("settled")).status, "duplicate");
    assert.equal(preflights, 0);
    assert.equal((await confirm("no-send")).reasonCode, "proto.sessionNotFound");
    eligible = false;
    assert.equal((await scoped("blocked")).reasonCode, "SOURCE_CHECKOUT_CHANGED");
    assert.equal((await confirm("blocked-adopt")).reasonCode, "proto.sessionNotFound");
    eligible = true;
    code = "SOURCE_CHECKOUT_UNAVAILABLE";
    assert.equal((await scoped("probe")).reasonCode, code);
    assert.equal((await confirm("probe-adopt")).reasonCode, "proto.sessionNotFound");
    assert.equal(preflights, 1);
    code = "SOURCE_CHECKOUT_CHANGED";
    assert.equal((await scoped("failed")).reasonCode, code);
    assert.equal(loads, 1);
    assert.equal(gateway.pruneDetachedChildPublishers(2_000, 0), 1);
    assert.equal((await confirm("expired")).reasonCode, "proto.sessionNotFound");
    assert.equal((await scoped("without-history")).reasonCode, code);
    assert.equal(
      (await gateway.handleCommand({ ...send, commandId: "no-scope" })).reasonCode,
      "proto.sessionNotFound",
    );
    assert.deepEqual(executed, []);
    assert.equal((await confirm("confirm")).status, "accepted");
    assert.equal((await confirm("confirm")).status, "duplicate");
    assert.equal((await confirm("consumed")).reasonCode, "proto.sessionNotFound");
    assert.equal(preflights, 3);
    assert.equal(loads, 2);
    assert.equal(attempts, 4);
    assert.deepEqual(executed, ["confirm"]);
    assert.equal((await scoped("manual")).status, "accepted");
    assert.deepEqual(executed, ["confirm", "manual"]);
    assert.equal(preflights, 3);
  });
}

test("releasing a session during checkout preflight cannot resurrect the old recovery scope", async (t) => {
  const entering = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let loads = 0;
  const { gateway } = fixture({
    sessionExists: () => false,
    validateConversationReadScope: async () => {},
    observeColdSessionForRead: async () => {
      entering.resolve();
      await resume.promise;
      return { status: "deferred" };
    },
    loadPersistedEvents: async () => {
      loads++;
      return { events: [event(1)], synthesized: true };
    },
    resumePersistedSession: async (id) => {
      gateway.rollbackFailedSessionResume(id);
      throw Object.assign(new Error("probe"), { code: "SOURCE_CHECKOUT_CHANGED" });
    },
  });
  t.after(() => gateway.dispose());
  const request = { sessionId: "session-one", clientId: "fixture-client", issuedAt: 1_000 };
  const failed = gateway.handleCommand({
    ...request,
    type: "sendText",
    commandId: "send",
    payload: { text: "draft" },
    activationWorkspace: { workspacePath: "/fixture", workspaceKey: "fixture" },
  });
  await entering.promise;
  gateway.disposeSession(request.sessionId);
  resume.resolve();
  assert.equal((await failed).status, "rejected");
  const ack = await gateway.handleCommand({
    ...request,
    type: "adoptSourceCheckout",
    commandId: "adopt",
    payload: {},
  });
  assert.equal(ack.reasonCode, "proto.sessionNotFound");
  assert.equal(loads, 0);
});

test("gateway preserves all public method arities at its original entrypoint", () => {
  const expected = {
    updateSharedContextImport: 2,
    setConnectionFlowState: 1,
    ingest: 2,
    waitForProjectionEventCommit: 2,
    waitForPermissionGrantCommit: 2,
    ingestDetachedLiveSession: 3,
    pruneDetachedChildPublishers: 0,
    subscribeSessionsIndex: 1,
    subscribeSessionsIndexReserved: 1,
    subscribeWorkspaceConfig: 1,
    subscribeWorkspaceConfigReserved: 1,
    publishWorkspaceConfig: 2,
    subscribe: 1,
    subscribeReserved: 1,
    resyncReserved: 1,
    rowsRange: 1,
    plans: 1,
    workflowRunEvents: 1,
    workflowRuns: 1,
    workflowRunArtifacts: 1,
    workflowRunArtifactData: 1,
    workflowRunArtifactRead: 1,
    workflowRunWorkspace: 1,
    workflowRunNodeResult: 1,
    fileChanges: 1,
    backgroundBashOutput: 1,
    fileRewindPreview: 1,
    attachmentBegin: 1,
    attachmentChunk: 1,
    attachmentCommit: 1,
    attachmentAbort: 1,
    attachmentRead: 1,
    conversationAttachmentRead: 1,
    conversationAttachmentStat: 1,
    attachmentPreviewSource: 1,
    unsubscribe: 1,
    handleCommand: 1,
    queryCommands: 1,
    getQueueItem: 2,
    hasQueueItemKind: 2,
    hasQueuedDelivery: 2,
    getQueueLength: 1,
    hasResidencyBlockingCommands: 1,
    getQueueHead: 1,
    getInputRoutingMode: 1,
    getSessionFollowupMode: 1,
    getMessageIdForRow: 2,
    resolveRowActionTarget: 3,
    getMessageIdsForTurnRow: 2,
    isLatestAssistantSegmentRow: 2,
    resolveStableForkCandidate: 2,
    isLatestRetryAssistantRow: 2,
    isLatestEditableUserRow: 2,
    getActiveCuaTurn: 1,
    getTurnIdForRow: 2,
    getTurnRewindAnchor: 2,
    disposeSession: 1,
    rollbackFailedSessionResume: 1,
    refreshPersistedSessionView: 1,
    ensureSessionActivated: 2,
    deactivateSession: 1,
    assertSessionRuntimeDeactivatable: 1,
    hasConversationSubscribers: 1,
    hasDisconnectedSubscriberHistory: 1,
    hasWorkKeepingAgentResident: 0,
    collectMemoryDiagnostics: 0,
    dispose: 0,
    flushNow: 1,
  } satisfies Record<keyof ConversationV4Gateway, number>;
  for (const [name, arity] of Object.entries(expected)) {
    const method = ConversationV4Gateway.prototype[name as keyof ConversationV4Gateway];
    assert.equal(method.length, arity, name);
  }
  assert.equal(ConversationV4Gateway.length, 1);
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${clientMode}: initial ACK admission precedes online wires and retains owner`, async () => {
    const { gateway, wires } = fixture();
    try {
      const initial = await gateway.subscribeReserved({ ...subscribeParams, clientMode });
      assert.ok(initial.initialWires.length > 0);
      gateway.ingest("session-one", event(1));
      gateway.setConnectionFlowState({ connectionId: "connection-one", state: "saturated" });
      gateway.setConnectionFlowState({ connectionId: "connection-one", state: "drained" });
      assert.equal(wires.length, 0);
      await assert.rejects(
        () =>
          gateway.resyncReserved({
            topic: subscribeParams.topic,
            connectionId: "other-connection",
            subscriptionId: initial.ack.subscriptionId,
            base: null,
          }),
        /notOwned/,
      );
      assert.equal(initial.commit(), true);
      gateway.setConnectionFlowState({ connectionId: "connection-one", state: "saturated" });
      gateway.setConnectionFlowState({ connectionId: "connection-one", state: "drained" });
      assert.ok(wires.length > 0);
      assert.ok(wires.every((wire) => wire.deliveryKind === "online"));
      gateway.unsubscribe({
        topic: subscribeParams.topic,
        connectionId: "other-connection",
        subscriptionId: initial.ack.subscriptionId,
      });
      assert.equal(gateway.hasConversationSubscribers("session-one"), true);
      const recovery = await gateway.resyncReserved({
        topic: subscribeParams.topic,
        connectionId: subscribeParams.connectionId,
        subscriptionId: initial.ack.subscriptionId,
        base: { logEpoch: "epoch-one", seq: 0 },
      });
      assert.equal(recovery.ack.subscriptionId, initial.ack.subscriptionId);
      assert.ok(recovery.initialWires.every((wire) => wire.deliveryKind === "recovery"));
      assert.equal(recovery.commit(), true);
    } finally {
      gateway.dispose();
    }
  });
}

test("raw gaps drain in order and an aborted commit cannot later become canonical", async () => {
  const { gateway } = fixture();
  try {
    const subscribed = await gateway.subscribe(subscribeParams);
    gateway.ingest("session-one", event(2));
    const controller = new AbortController();
    const waiting = gateway.waitForProjectionEventCommit("session-one", "event-2", {
      signal: controller.signal,
    });
    const rejected = assert.rejects(waiting, /aborted/);
    controller.abort();
    await rejected;
    gateway.ingest("session-one", event(1));
    await gateway.waitForProjectionEventCommit("session-one", "event-1");
    await assert.rejects(gateway.waitForProjectionEventCommit("session-one", "event-2"), /aborted/);
    gateway.ingest("session-one", event(3));
    await gateway.waitForProjectionEventCommit("session-one", "event-3");
    const flushed = gateway.flushNow(subscribed.ack.subscriptionId);
    assert.equal(flushed?.fromSeq, 0);
    assert.equal(flushed?.toSeq, 3);
  } finally {
    gateway.dispose();
  }
});

test("detached child pruning snapshots the original map before reentrant callbacks", () => {
  let added = false;
  const { gateway } = fixture({
    sessionExists: () => false,
    onDebug: (message) => {
      if (!added && message.startsWith("release detached")) {
        added = true;
        gateway.ingestDetachedLiveSession("late-child", terminal("late-child"), "parent");
      }
    },
  });
  function terminal(sessionId: string): SessionEvent {
    return {
      ...event(1, sessionId),
      type: SessionEventType.TurnComplete,
      payload: { resultType: "success" },
    } as SessionEvent;
  }
  try {
    gateway.ingestDetachedLiveSession("first-child", terminal("first-child"), "parent");
    assert.equal(gateway.pruneDetachedChildPublishers(Date.now() + 1_000, 0), 1);
    assert.equal(gateway.collectMemoryDiagnostics().detachedLive, 1);
    assert.equal(gateway.pruneDetachedChildPublishers(Date.now() + 1_000, 0), 1);
    assert.equal(gateway.collectMemoryDiagnostics().detachedLive, 0);
  } finally {
    gateway.dispose();
  }
});
