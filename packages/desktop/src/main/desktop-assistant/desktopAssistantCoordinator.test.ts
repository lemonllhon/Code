import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
  assistantToHostMessageSchema,
  hostToAssistantMessageSchema,
  type AssistantToHostMessage,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import {
  createDesktopAssistantCoordinator,
  type DesktopAssistantBindingTarget,
  type DesktopAssistantHostPort,
} from "./desktopAssistantCoordinator.js";
import { forwardSessionProgressToAssistant } from "./desktopAssistantMainControllerActions.js";
import { createAssistantSubmissionControl } from "./desktopAssistantSubmissionControl.js";
import type {
  AssistantBridgeTransport,
  SpawnAssistantBridgeOptions,
} from "./desktopAssistantProcessTransport.js";

const repoRoot = resolve(import.meta.dirname, "../../../../..");
const rustBinary = resolve(
  repoRoot,
  "crates/lcode-dive/target/debug",
  process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive",
);

function localTarget(
  overrides: Partial<DesktopAssistantBindingTarget> = {},
): DesktopAssistantBindingTarget {
  return {
    ownerWindowId: 10,
    ownerHostId: "host-A",
    workspacePath: "/local/project",
    clientMode: "desktop-continuous",
    sessionId: "sess-1",
    workspaceDisplayName: "Project",
    sessionDisplayName: "Session 1",
    modeCapabilities: { ask: true, look: false, act: false },
    ...overrides,
  };
}

function createFakeHostPort() {
  const submits: Array<{ requestId: string; mode: string; text: string; ownerHostId: string }> = [];
  const takeovers: Array<{
    ownerHostId: string;
    sessionId: string;
    expectedTurnId: string;
    clientId: string;
  }> = [];
  const cancelledAttempts: string[] = [];
  let audioGate: PromiseWithResolvers<void> | null = null;
  let audioEntered = Promise.withResolvers<void>();
  let takeoverWaiter: ((count: number) => void) | null = null;

  const port: DesktopAssistantHostPort = {
    async submitText(params) {
      submits.push({
        requestId: params.requestId,
        mode: params.mode,
        text: params.text,
        ownerHostId: params.ownerHostId,
      });
      return { status: "accepted", commandId: `cmd-${params.requestId}` };
    },
    async stopExecution() {
      return { status: "accepted" };
    },
    async takeOverComputerUse(params) {
      takeovers.push({
        ownerHostId: params.ownerHostId,
        sessionId: params.sessionId,
        expectedTurnId: params.expectedTurnId,
        clientId: params.clientId,
      });
      takeoverWaiter?.(takeovers.length);
      return { status: "accepted" };
    },
    async navigate() {
      return { accepted: true };
    },
    async startDictation() {},
    async pushAudio() {
      audioEntered.resolve();
      if (audioGate) await audioGate.promise;
    },
    async finishDictation() {},
    async cancelDictation(params) {
      cancelledAttempts.push(params.attemptId);
    },
  };

  return {
    port,
    submits,
    takeovers,
    cancelledAttempts,
    blockAudio: () => {
      audioEntered = Promise.withResolvers<void>();
      audioGate = Promise.withResolvers<void>();
      return { entered: audioEntered.promise, release: () => audioGate?.resolve() };
    },
    waitForTakeoverCount: (expected: number) =>
      new Promise<void>((resolveWait) => {
        if (takeovers.length >= expected) {
          resolveWait();
          return;
        }
        takeoverWaiter = (count) => {
          if (count >= expected) {
            takeoverWaiter = null;
            resolveWait();
          }
        };
      }),
  };
}

function createSimulatedProcess() {
  const sentToChild: HostToAssistantMessage[] = [];
  const messageWaiters: Array<(msg: HostToAssistantMessage) => void> = [];
  let hooks!: SpawnAssistantBridgeOptions;
  let spawnedResolve!: () => void;
  const spawned = new Promise<void>((r) => {
    spawnedResolve = r;
  });
  let exitResolver!: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    exitResolver = resolve;
  });

  const spawnProcess = (options: SpawnAssistantBridgeOptions): AssistantBridgeTransport => {
    hooks = options;
    spawnedResolve();
    return {
      pid: 7777,
      exited,
      send(msg) {
        sentToChild.push(msg);
        for (const w of Array.from(messageWaiters)) w(msg);
        return true;
      },
      async shutdown() {
        exitResolver({ code: 0, signal: null });
        hooks.onExit({ code: 0, signal: null, expected: true });
      },
      kill() {
        exitResolver({ code: 1, signal: "SIGKILL" });
        hooks.onExit({ code: 1, signal: "SIGKILL", expected: true });
      },
    };
  };

  const waitForHostMessage = (predicate: (msg: HostToAssistantMessage) => boolean) =>
    new Promise<HostToAssistantMessage>((resolveMsg) => {
      const existing = sentToChild.find(predicate);
      if (existing) {
        resolveMsg(existing);
        return;
      }
      const listener = (msg: HostToAssistantMessage) => {
        if (!predicate(msg)) return;
        const idx = messageWaiters.indexOf(listener);
        if (idx >= 0) messageWaiters.splice(idx, 1);
        resolveMsg(msg);
      };
      messageWaiters.push(listener);
    });

  return {
    spawnProcess,
    spawned,
    sentToChild,
    waitForHostMessage,
    emitFromChild: (msg: AssistantToHostMessage) => hooks.onMessage(msg),
    getNonce: () => hooks.nonce,
    crashChild: () => {
      exitResolver({ code: 137, signal: "SIGKILL" });
      hooks.onExit({ code: 137, signal: "SIGKILL", expected: false });
    },
  };
}

test("accepts optional continuous capture and limits island previews to 512 units", () => {
  const header = { bindingId: "b", bindingGeneration: 1 };
  const start = {
    ...header,
    type: "assistant.dictationStart",
    requestId: "r",
    attemptId: "a",
    targetKey: "island",
  };
  assert.ok(assistantToHostMessageSchema.safeParse(start).success);
  assert.ok(assistantToHostMessageSchema.safeParse({ ...start, continuous: true }).success);
  const progress = {
    ...header,
    type: "host.progress",
    progressSeq: 1,
    phase: "running",
    planSummary: "计划",
    toolSummary: "CUA",
    replySummary: "回复",
  };
  assert.ok(hostToAssistantMessageSchema.safeParse(progress).success);
  assert.equal(
    hostToAssistantMessageSchema.safeParse({ ...progress, replySummary: "a".repeat(513) }).success,
    false,
  );
});

for (const assistantVersion of ["0.2.0", "0.3.0"]) {
  test(`promotes only the current draft and gates progress details for ${assistantVersion}`, async (t) => {
    const sim = createSimulatedProcess();
    const coordinator = createDesktopAssistantCoordinator({
      binaryPath: "simulated",
      hostPort: createFakeHostPort().port,
      spawnProcess: sim.spawnProcess,
    });
    t.after(() => coordinator.dispose());
    const target = localTarget({
      sessionId: "draft-local-session",
      workspaceIdentity: "local-island",
    });
    const start = coordinator.bindAndEnsureStarted(target);
    await sim.spawned;
    assert.equal(coordinator.sendShortcutAction("toggleDictation"), false);
    sim.emitFromChild({
      type: "assistant.hello",
      protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
      protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
      assistantVersion,
      pid: 7777,
      nonce: sim.getNonce(),
      capabilities: ["draft", "progress", "voiceCapture"],
    });
    const issued = await start;
    const info = { ...target, ...issued, sessionId: "session-real" };
    assert.equal(coordinator.promoteDraftSession({ ...info, bindingGeneration: 5 }), false);
    assert.equal(coordinator.promoteDraftSession({ ...info, workspaceIdentity: "other" }), false);
    assert.equal(coordinator.promoteDraftSession(info), true);
    assert.equal(coordinator.promoteDraftSession({ ...info, sessionId: "stale" }), false);
    assert.equal(coordinator.getActiveBinding()?.bindingId, issued.bindingId);
    assert.equal(coordinator.getActiveBinding()?.sessionId, "session-real");
    const update = {
      ownerHostId: info.ownerHostId,
      workspaceKey: "local-island",
      sessionId: info.sessionId,
      phase: "running" as const,
    };
    const details = { planSummary: "打开", toolSummary: "CUA", replySummary: "进行中" };
    const pendingApproval = {
      interactionId: "approval-1",
      summary: "批准操作",
      scopeDisplayName: "CUA",
    };
    assert.equal(
      coordinator.projectProgress({
        ...update,
        ...details,
        pendingApproval,
        phase: "waitingApproval",
        activeForegroundExecutionId: "exec-1",
      }),
      true,
    );
    assert.equal(
      coordinator.projectProgress({ ...update, cuaTurn: { turnId: "t", toolCallId: "c" } }),
      true,
    );
    const messages = sim.sentToChild.filter((msg) => msg.type === "host.progress");
    assert.equal(messages.length, 2);
    for (const message of messages) {
      assert.equal(message.phase, "waitingApproval");
      assert.deepEqual(message.pendingApproval, pendingApproval);
      assert.equal(message.activeForegroundExecutionId, "exec-1");
      for (const [key, value] of Object.entries(details)) {
        if (assistantVersion === "0.2.0") assert.equal(key in message, false);
        else assert.equal(Reflect.get(message, key), value);
      }
    }
    coordinator.projectProgress({
      ...update,
      planSummary: undefined,
      toolSummary: undefined,
      replySummary: undefined,
    });
    assert.equal("replySummary" in (sim.sentToChild.at(-1) ?? {}), false);
    assert.equal("pendingApproval" in (sim.sentToChild.at(-1) ?? {}), false);
    assert.equal("activeForegroundExecutionId" in (sim.sentToChild.at(-1) ?? {}), false);
    coordinator.projectProgress({
      ...update,
      ...details,
      activeForegroundExecutionId: "previous",
      pendingApproval,
    });
    assert.ok(coordinator.resetToDraftSession(info));
    const reset = sim.sentToChild.at(-1);
    assert.ok(reset?.type === "host.progress" && reset.phase === "idle");
    assert.equal(reset.pendingApproval, undefined);
    assert.equal(reset.activeForegroundExecutionId, undefined);
    await coordinator.bindAndEnsureStarted(localTarget());
    coordinator.projectProgress({ ...update, workspaceKey: "/local/project", sessionId: "sess-1" });
    assert.equal("toolSummary" in (sim.sentToChild.at(-1) ?? {}), false);
  });
}

test("enforces local-only binding, handshake gate, mode restrictions, dedup, priority control and crash takeover", async (t) => {
  const host = createFakeHostPort();
  const sim = createSimulatedProcess();
  const coordinator = createDesktopAssistantCoordinator({
    binaryPath: "simulated",
    hostPort: host.port,
    spawnProcess: sim.spawnProcess,
  });
  t.after(() => coordinator.dispose());

  const remoteId = buildRemoteWorkspaceIdentity("/repo", {
    kind: "ssh",
    host: "example.com",
    port: 22,
    username: "u",
  });
  await assert.rejects(
    coordinator.bindAndEnsureStarted(localTarget({ clientMode: "web-remote-replayable" })),
    { code: "local_only" },
  );
  await assert.rejects(
    coordinator.bindAndEnsureStarted(localTarget({ remoteSessionId: "ssh-1" })),
    { code: "local_only" },
  );
  await assert.rejects(
    coordinator.bindAndEnsureStarted(localTarget({ workspaceIdentity: remoteId })),
    { code: "local_only" },
  );

  const bindPromise = coordinator.bindAndEnsureStarted(localTarget());
  await sim.spawned;

  const earlyErrPromise = sim.waitForHostMessage(
    (m) => m.type === "host.error" && m.code === "handshake_required",
  );
  sim.emitFromChild({
    type: "assistant.submit",
    requestId: "req-early",
    bindingId: "unknown",
    bindingGeneration: 1,
    draftVersion: 1,
    text: "early",
    mode: "ask",
  });
  await earlyErrPromise;

  const badAckPromise = sim.waitForHostMessage(
    (m) => m.type === "host.helloAck" && m.accepted === false,
  );
  sim.emitFromChild({
    type: "assistant.hello",
    protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
    protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
    assistantVersion: "0.1.0",
    pid: 7777,
    nonce: "wrong-nonce",
    capabilities: ["draft", "progress", "voiceCapture", "takeover"],
  });
  await badAckPromise;

  sim.emitFromChild({
    type: "assistant.hello",
    protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
    protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
    assistantVersion: "0.1.0",
    pid: 7777,
    nonce: sim.getNonce(),
    capabilities: ["draft", "progress", "voiceCapture", "takeover"],
  });
  const bound = await bindPromise;
  assert.equal(bound.reusedProcess, false);
  assert.equal(coordinator.getActiveAssistantPid(), 7777);

  coordinator.onOwnerWindowMinimized(10);
  assert.ok(coordinator.getActiveBinding());

  const actRejectedPromise = sim.waitForHostMessage(
    (m) => m.type === "host.submitAck" && m.requestId === "req-act-blocked",
  );
  sim.emitFromChild({
    type: "assistant.submit",
    requestId: "req-act-blocked",
    bindingId: bound.bindingId,
    bindingGeneration: bound.bindingGeneration,
    draftVersion: 1,
    text: "click button",
    mode: "act",
  });
  const actRejected = await actRejectedPromise;
  assert.equal(actRejected.type, "host.submitAck");
  if (actRejected.type === "host.submitAck") {
    assert.equal(actRejected.status, "rejected");
    assert.equal(actRejected.reasonCode, "mode_not_allowed");
  }
  assert.equal(host.submits.length, 0);

  const dupAckPromise = sim.waitForHostMessage(
    (m) => m.type === "host.submitAck" && m.requestId === "req-ask-1" && m.status === "duplicate",
  );
  const accAckPromise = sim.waitForHostMessage(
    (m) => m.type === "host.submitAck" && m.requestId === "req-ask-1" && m.status === "accepted",
  );
  for (let i = 0; i < 2; i += 1) {
    sim.emitFromChild({
      type: "assistant.submit",
      requestId: "req-ask-1",
      bindingId: bound.bindingId,
      bindingGeneration: bound.bindingGeneration,
      draftVersion: 1,
      text: "解释一下",
      mode: "ask",
    });
  }
  await Promise.all([dupAckPromise, accAckPromise]);
  assert.equal(host.submits.length, 1);

  const audio = host.blockAudio();
  const readyDictation = sim.waitForHostMessage(
    (m) => m.type === "host.dictationEvent" && m.attemptId === "att-1" && m.kind === "ready",
  );
  sim.emitFromChild({
    type: "assistant.dictationStart",
    requestId: "req-d-1",
    bindingId: bound.bindingId,
    bindingGeneration: bound.bindingGeneration,
    attemptId: "att-1",
    targetKey: "draft:1",
  });
  await readyDictation;
  assert.equal(coordinator.captureLease.current()?.holderKind, "assistant");

  sim.emitFromChild({
    type: "assistant.dictationAudio",
    bindingId: bound.bindingId,
    bindingGeneration: bound.bindingGeneration,
    attemptId: "att-1",
    seq: 0,
    pcmBase64: Buffer.alloc(32, 1).toString("base64"),
  });
  await audio.entered;

  // Audio seq 0 is blocked inside pushAudio; priority takeover must STILL complete immediately!
  coordinator.projectProgress({
    ownerHostId: "host-A",
    workspaceKey: "/local/project",
    sessionId: "sess-1",
    phase: "running",
    cuaTurn: { turnId: "turn-live", toolCallId: "call-1" },
  });
  const takeoverAck = sim.waitForHostMessage(
    (m) => m.type === "host.controlAck" && m.requestId === "req-to-priority",
  );
  sim.emitFromChild({
    type: "assistant.takeOverComputerUse",
    requestId: "req-to-priority",
    bindingId: bound.bindingId,
    bindingGeneration: bound.bindingGeneration,
    expectedTurnId: "turn-live",
  });
  await takeoverAck;
  assert.equal(host.takeovers.length, 1);
  assert.equal(host.takeovers[0]?.expectedTurnId, "turn-live");

  // Unexpected crash cancels active dictation, releases capture lease, and requests crash takeover on original Host.
  const crashTakeoverDone = host.waitForTakeoverCount(2);
  sim.crashChild();
  audio.release();
  await crashTakeoverDone;
  assert.equal(coordinator.captureLease.current(), null);
  assert.deepEqual(host.cancelledAttempts, ["att-1"]);
  assert.equal(host.takeovers[1]?.ownerHostId, "host-A");
  assert.ok(host.takeovers[1]?.clientId.startsWith("desktop-assistant-disconnect-"));
  assert.equal(coordinator.getActiveBinding(), null);
  assert.equal(coordinator.getActiveAssistantPid(), null);
});

test("owner window close or Host exit invalidates binding and never silently transfers to another window", async (t) => {
  const host = createFakeHostPort();
  const sim = createSimulatedProcess();
  const coordinator = createDesktopAssistantCoordinator({
    binaryPath: "simulated",
    hostPort: host.port,
    spawnProcess: sim.spawnProcess,
  });
  t.after(() => coordinator.dispose());

  const p = coordinator.bindAndEnsureStarted(
    localTarget({ ownerWindowId: 1, ownerHostId: "host-1" }),
  );
  await sim.spawned;
  sim.emitFromChild({
    type: "assistant.hello",
    protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
    protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
    assistantVersion: "0.1.0",
    pid: 7777,
    nonce: sim.getNonce(),
    capabilities: ["draft", "progress", "takeover"],
  });
  const first = await p;

  coordinator.onOwnerWindowClosed(2);
  assert.equal(coordinator.getActiveBinding()?.ownerWindowId, 1);

  coordinator.onOwnerWindowClosed(1);
  assert.equal(coordinator.getActiveBinding(), null);
  const invalidated = sim.sentToChild.find(
    (m) => m.type === "host.bindingUpdated" && m.state === "invalidated",
  );
  assert.ok(invalidated);

  const staleErrPromise = sim.waitForHostMessage(
    (m) => m.type === "host.error" && m.requestId === "req-after-close",
  );
  sim.emitFromChild({
    type: "assistant.submit",
    requestId: "req-after-close",
    bindingId: first.bindingId,
    bindingGeneration: first.bindingGeneration,
    draftVersion: 1,
    text: "should not transfer",
    mode: "ask",
  });
  const staleErr = await staleErrPromise;
  assert.equal(host.submits.length, 0);
  if (staleErr.type === "host.error") assert.equal(staleErr.code, "stale_generation");

  const rebound = await coordinator.bindAndEnsureStarted(localTarget({ ownerWindowId: 2 }));
  sim.emitFromChild({
    type: "assistant.dictationStart",
    requestId: "start-2",
    bindingId: rebound.bindingId,
    bindingGeneration: rebound.bindingGeneration,
    attemptId: "recording-2",
    targetKey: "draft",
    continuous: true,
  });
  await sim.waitForHostMessage(
    (msg) =>
      msg.type === "host.dictationEvent" && msg.attemptId === "recording-2" && msg.kind === "ready",
  );
  const pending = host.blockAudio();
  sim.emitFromChild({
    type: "assistant.dictationAudio",
    bindingId: rebound.bindingId,
    bindingGeneration: rebound.bindingGeneration,
    attemptId: "recording-2",
    seq: 0,
    pcmBase64: Buffer.alloc(32, 1).toString("base64"),
  });
  await pending.entered;
  coordinator.onOwnerContextChanged(1);
  assert.ok(coordinator.captureLease.current());
  coordinator.onOwnerContextChanged(2);
  pending.release();
  assert.equal(coordinator.getActiveBinding(), null);
  assert.equal(coordinator.captureLease.current(), null);
  assert.deepEqual(host.cancelledAttempts, ["recording-2"]);
  assert.equal(
    coordinator.forwardDictationEvent({
      attemptId: "recording-2",
      channelGeneration: 0,
      eventSeq: 2,
      kind: "final",
      text: "late",
    }),
    false,
  );
});

test(
  "real compiled Rust lcode-dive binary completes live stdio handshake, single-instance rebind, and clean shutdown",
  { skip: !existsSync(rustBinary) },
  async (t) => {
    const host = createFakeHostPort();
    const coordinator = createDesktopAssistantCoordinator({
      binaryPath: rustBinary,
      hostPort: host.port,
    });
    t.after(() => coordinator.dispose());

    const first = await coordinator.bindAndEnsureStarted(
      localTarget({ ownerWindowId: 100, ownerHostId: "host-real-1" }),
    );
    assert.equal(first.reusedProcess, false);
    const pid = coordinator.getActiveAssistantPid();
    assert.ok(pid && pid > 0);

    const second = await coordinator.bindAndEnsureStarted(
      localTarget({ ownerWindowId: 100, ownerHostId: "host-real-1", sessionId: "sess-2" }),
    );
    assert.equal(second.reusedProcess, true);
    assert.equal(coordinator.getActiveAssistantPid(), pid);
    assert.equal(second.bindingGeneration, first.bindingGeneration + 1);

    assert.equal(
      coordinator.projectProgress({
        ownerHostId: "host-real-1",
        workspaceKey: "/local/project",
        sessionId: "sess-2",
        phase: "running",
        planSummary: "计划",
        toolSummary: "ComputerUse",
        replySummary: "进行中",
        cuaTurn: { turnId: "t-real", toolCallId: "c-real" },
      }),
      true,
    );
    assert.equal(
      coordinator.projectProgress({
        ownerHostId: "host-foreign",
        workspaceKey: "/local/project",
        sessionId: "sess-2",
        phase: "running",
      }),
      false,
    );

    await coordinator.dispose();
    assert.equal(coordinator.getActiveAssistantPid(), null);
  },
);

for (const state of [
  "completed",
  "error",
  "admitting",
  "old",
  "main",
  "active",
  "settled",
] as const) {
  test(`assistant disconnect keeps cancellation scoped to the latest submission (${state})`, async (t) => {
    const sim = createSimulatedProcess();
    const host = createFakeHostPort();
    const stopped: string[] = [];
    const cancelled: string[] = [];
    const gate = Promise.withResolvers<void>();
    const waiting = state === "completed" || state === "error";
    host.port.stopExecution = async (input) => {
      stopped.push(input.expectedForegroundExecutionId);
      return { status: "accepted" };
    };
    const pending = createAssistantSubmissionControl(host.port.stopExecution);
    const send = host.port.submitText;
    host.port.submitText = async (request) => {
      const next = request.requestId === "B";
      const submission = pending.begin(request);
      if (next && waiting) await gate.promise;
      if (!submission.isCurrent()) return { status: "rejected" };
      submission.onDispatch(request.sessionId, `cmd-${request.requestId}`);
      const result = await send(request);
      if (next && state === "admitting") await gate.promise;
      submission.settle(result.status);
      return result;
    };
    host.port.cancelSubmission = (input) => {
      cancelled.push(input.expectedSubmitRequestId);
      return pending.cancel(input);
    };
    const coordinator = createDesktopAssistantCoordinator({
      binaryPath: "simulated",
      hostPort: host.port,
      spawnProcess: sim.spawnProcess,
    });
    t.after(() => coordinator.dispose());
    const target = localTarget();
    const start = coordinator.bindAndEnsureStarted(target);
    await sim.spawned;
    sim.emitFromChild({
      type: "assistant.hello",
      protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
      protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
      assistantVersion: "0.4.0",
      pid: 7777,
      nonce: sim.getNonce(),
      capabilities: ["draft", "progress"],
    });
    const { bindingId, bindingGeneration } = await start;
    function submit(requestId: string) {
      sim.emitFromChild({
        type: "assistant.submit",
        bindingId,
        bindingGeneration,
        requestId,
        draftVersion: 1,
        text: "hello",
        mode: "ask",
      });
      return sim.waitForHostMessage(
        (m) => m.type === "host.submitAck" && m.requestId === requestId,
      );
    }
    function project(phase: "running" | "completed" | "error", active?: string, settled?: string) {
      const update = {
        workspaceKey: target.workspacePath,
        sessionId: target.sessionId,
        phase,
        activeForegroundExecutionId: active && `exec-${active}`,
        activeSourceCommandId: active && `cmd-${active}`,
        lastSettledInputCommandId: settled && `cmd-${settled}`,
      };
      pending.observe(update);
      if (!coordinator.getActiveBinding()) return;
      forwardSessionProgressToAssistant({
        coordinator,
        activeCuaTurnId: active === "main" ? "main-turn" : null,
        onPendingApprovalChange() {},
        update,
      });
      const frame = sim.sentToChild.at(-1);
      assert.ok(frame?.type === "host.progress");
      assert.equal("activeSourceCommandId" in frame || "lastSettledInputCommandId" in frame, false);
    }
    await submit("A");
    project("running", "A");
    const ack = submit("B");
    if (waiting) project(state, undefined, "A");
    else if (state !== "admitting") {
      await ack;
      if (state === "main") project("running", "main", "A");
      if (state === "active") project("running", "B", "A");
      if (state === "settled") project("running", "main", "B");
    }
    sim.crashChild();
    gate.resolve();
    // 已派发的 B 可以在小窗退出后才拿到执行 ID，此时仍须精确停止，不能误停主窗口。
    if (state === "admitting" || state === "old" || state === "main") project("running", "B", "A");
    await coordinator.dispose();
    assert.deepEqual(
      host.submits.map((s) => s.requestId),
      waiting ? ["A"] : ["A", "B"],
    );
    assert.deepEqual(cancelled, state === "settled" || state === "active" ? [] : ["B"]);
    const expectedStops = state === "admitting" || state === "old" ? ["exec-A"] : [];
    if (!waiting && state !== "settled") expectedStops.push("exec-B");
    assert.deepEqual(stopped, expectedStops);
    assert.deepEqual(host.takeovers, []);
  });
}

test("an assistant crash stops its own foreground task and releases CUA independently", async (t) => {
  const sim = createSimulatedProcess();
  const host = createFakeHostPort();
  const stopped: string[] = [];
  host.port.stopExecution = async (input) => {
    stopped.push(input.sessionId + "/" + input.expectedForegroundExecutionId);
    return { status: "accepted" };
  };
  const coord = createDesktopAssistantCoordinator({
    binaryPath: "simulated",
    hostPort: host.port,
    spawnProcess: sim.spawnProcess,
  });
  t.after(() => coord.dispose());
  const target = localTarget();
  const start = coord.bindAndEnsureStarted(target);
  await sim.spawned;
  sim.emitFromChild({
    type: "assistant.hello",
    protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
    protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
    assistantVersion: "0.3.0",
    pid: 7777,
    nonce: sim.getNonce(),
    capabilities: ["draft", "progress"],
  });
  const { bindingId, bindingGeneration } = await start;
  const same = { bindingId, bindingGeneration };
  sim.emitFromChild({
    ...same,
    type: "assistant.submit",
    requestId: "submission",
    draftVersion: 1,
    text: "hello",
    mode: "ask",
  });
  await sim.waitForHostMessage((m) => m.type === "host.submitAck");
  coord.projectProgress({
    ownerHostId: target.ownerHostId,
    workspaceKey: target.workspacePath,
    sessionId: target.sessionId,
    phase: "running",
    activeForegroundExecutionId: "mine",
    activeSourceCommandId: "cmd-submission",
    cuaTurn: { turnId: "myturn", toolCallId: "cu" },
  });
  coord.projectProgress({
    ownerHostId: target.ownerHostId,
    workspaceKey: target.workspacePath,
    sessionId: target.sessionId,
    phase: "idle",
  });
  const afterOperation = sim.sentToChild.at(-1);
  assert.ok(
    afterOperation?.type === "host.progress" &&
      afterOperation.phase === "running" &&
      afterOperation.activeForegroundExecutionId === "mine",
  );
  coord.projectProgress({
    ownerHostId: target.ownerHostId,
    workspaceKey: target.workspacePath,
    sessionId: target.sessionId,
    phase: "running",
    cuaTurn: { turnId: "myturn", toolCallId: "cu" },
  });
  const reset = sim.waitForHostMessage(
    (m) => m.type === "host.controlAck" && m.requestId === "reset",
  );
  sim.emitFromChild({ ...same, type: "assistant.resetSession", requestId: "reset" });
  const blocked = await reset;
  assert.ok(
    blocked.type === "host.controlAck" &&
      blocked.status === "rejected" &&
      blocked.reasonCode === "execution_active",
  );
  sim.crashChild();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(stopped, ["sess-1/mine"]);
  assert.deepEqual(
    host.takeovers.map((t) => t.expectedTurnId),
    ["myturn"],
  );
});

test("stop deduplicates requests and stale execution cannot invalidate a later submission", async (t) => {
  const host = createFakeHostPort();
  const sim = createSimulatedProcess();
  const requests: string[] = [];
  const stop = Promise.withResolvers<void>();
  host.port.stopExecution = async (input) => {
    requests.push(input.expectedForegroundExecutionId);
    await stop.promise;
    return { status: "accepted" };
  };
  const coordinator = createDesktopAssistantCoordinator({
    binaryPath: "simulation",
    hostPort: host.port,
    spawnProcess: sim.spawnProcess,
  });
  t.after(() => {
    stop.resolve();
    return coordinator.dispose();
  });
  const target = localTarget();
  const start = coordinator.bindAndEnsureStarted(target);
  await sim.spawned;
  sim.emitFromChild({
    type: "assistant.hello",
    protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
    protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
    assistantVersion: "0.3.0",
    pid: 7777,
    nonce: sim.getNonce(),
    capabilities: ["draft", "progress"],
  });
  const { bindingId, bindingGeneration } = await start;
  const msg = {
    type: "assistant.stop",
    bindingId,
    bindingGeneration,
    requestId: "one",
    expectedForegroundExecutionId: "first",
  } as const;
  const current = {
    ownerHostId: target.ownerHostId,
    workspaceKey: target.workspacePath,
    sessionId: target.sessionId,
    phase: "running" as const,
  };
  coordinator.projectProgress({ ...current, activeForegroundExecutionId: "first" });
  sim.emitFromChild(msg);
  sim.emitFromChild(msg);
  assert.deepEqual(requests, ["first"]);
  coordinator.projectProgress({ ...current, activeForegroundExecutionId: "next" });
  const rejected = sim.waitForHostMessage(
    (m) => m.type === "host.controlAck" && m.requestId === "stale",
  );
  sim.emitFromChild({ ...msg, requestId: "stale" });
  stop.resolve();
  const ack = await rejected;
  assert.ok(ack.type === "host.controlAck" && ack.status === "stale");
  await coordinator.bindAndEnsureStarted({ ...target, sessionId: "new-session" });
  // 只观察过运行投影，未由助手提交的主会话不在离开时被停止。
  assert.deepEqual(requests, ["first"]);
});

for (const version of ["0.3.0", "0.4.0"]) {
  test("model catalog respects the wire budget and binding revision for " + version, async (t) => {
    const sim = createSimulatedProcess();
    const coordinator = createDesktopAssistantCoordinator({
      binaryPath: "simulated",
      hostPort: createFakeHostPort().port,
      spawnProcess: sim.spawnProcess,
    });
    t.after(() => coordinator.dispose());
    const start = coordinator.bindAndEnsureStarted(localTarget());
    await sim.spawned;
    sim.emitFromChild({
      type: "assistant.hello",
      protocol: DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
      protocolVersion: DESKTOP_ASSISTANT_BRIDGE_VERSION,
      assistantVersion: version,
      pid: 7788,
      nonce: sim.getNonce(),
      capabilities: ["draft", "progress"],
    });
    await start;
    const items = Array.from({ length: 110 }, (_, i) => ({
      providerId: i < 100 ? "a" : "b",
      modelId: "m" + i,
      label: "模型".repeat(120),
      providerName: "供应商".repeat(80),
      supportsVisionInput: true as const,
    }));
    const config = {
      theme: "dark" as const,
      locale: "zh-CN" as const,
      configRevision: 2,
      modelOptions: items,
      modeCapabilities: localTarget().modeCapabilities,
      voiceSummary: { enabled: true, available: true, fallbackCount: 0 },
      computerUseSummary: { enabled: true, helperCompatible: true, permissionsReady: true },
    };
    const previous = sim.sentToChild.length;
    assert.ok(coordinator.sendConfigSummary(config));
    const frames = sim.sentToChild.slice(previous);
    const summary = frames[0];
    assert.ok(summary?.type === "host.configSummary");
    for (const frame of frames) {
      assert.ok(Buffer.byteLength(JSON.stringify(frame)) <= 64 * 1024);
      hostToAssistantMessageSchema.parse(frame);
    }
    if (version === "0.3.0") {
      assert.equal(frames.length, 1);
      assert.ok(summary.modelOptions?.length && summary.modelOptions.length <= 48);
      assert.ok(summary.modelOptions.every((item) => !("supportsVisionInput" in item)));
    } else {
      assert.equal(summary.modelOptions, undefined);
      const options = [];
      for (const frame of frames.slice(1)) {
        assert.ok(frame.type === "host.modelCatalogPage");
        assert.equal(frame.offset, options.length);
        assert.equal(frame.last, frame === frames.at(-1));
        assert.equal(frame.configRevision, 2);
        assert.equal(frame.bindingId, summary.bindingId);
        assert.equal(frame.bindingGeneration, summary.bindingGeneration);
        options.push(...frame.modelOptions);
      }
      assert.deepEqual(options, items);
    }
    const after = sim.sentToChild.length;
    assert.equal(coordinator.sendConfigSummary({ ...config, configRevision: 1 }), false);
    assert.equal(sim.sentToChild.length, after);
    assert.ok(
      coordinator.sendConfigSummary({
        ...config,
        configRevision: 3,
        modelOptions: items.slice(0, 1),
      }),
    );
    const single = sim.sentToChild.at(-1);
    assert.ok(single?.type === "host.configSummary");
    assert.equal(single.modelOptions?.length, 1);
    assert.equal(
      single.modelOptions?.[0]?.supportsVisionInput,
      version === "0.4.0" ? true : undefined,
    );
  });
}
