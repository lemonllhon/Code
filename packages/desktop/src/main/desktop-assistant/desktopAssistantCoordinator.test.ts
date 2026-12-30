import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  DESKTOP_ASSISTANT_BRIDGE_PROTOCOL,
  DESKTOP_ASSISTANT_BRIDGE_VERSION,
  type AssistantToHostMessage,
  type HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import {
  createDesktopAssistantCoordinator,
  type DesktopAssistantBindingTarget,
  type DesktopAssistantHostPort,
} from "./desktopAssistantCoordinator.js";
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
