import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  buildRemoteWorkspaceIdentity,
  type DesktopAssistantNavigationEvent,
  type DesktopAssistantRuntimeSnapshot,
} from "@lcode/shared";
import type {
  AssistantToHostMessage,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type { CuaTakeoverState } from "@lcode/shared/lcode-protocol-v4";
import { probeDesktopAssistantComponent } from "./desktopAssistantComponentProbe.js";
import { summarizeVoiceAvailability } from "./desktopAssistantHostBridge.js";
import {
  createDesktopAssistantMainController,
  type DesktopAssistantHostBridgeLike,
} from "./desktopAssistantMainController.js";
import { resolveStandaloneAssistantWorkspacePath } from "./desktopAssistantMainControllerHelpers.js";
import { pushAssistantConfigSummary } from "./desktopAssistantMainControllerActions.js";
import type {
  AssistantBridgeTransport,
  SpawnAssistantBridgeOptions,
} from "./desktopAssistantProcessTransport.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");
const RUST_BIN = resolve(
  REPO_ROOT,
  "crates/lcode-dive/target/debug",
  process.platform === "win32" ? "lcode-dive.exe" : "lcode-dive",
);

const silentLogger = { info() {}, warn() {}, error() {} };

function createMockBridge(options?: {
  voiceAvailable?: boolean;
  assistantEnabled?: boolean;
  onSubmit?: (text: string, mode: string) => void;
  onTakeover?: (turnId: string) => void;
  onNavigate?: (destination: string) => Promise<{ accepted: boolean }>;
  onDictationFinish?: (attemptId: string) => void;
  onDictationEvent?: (event: {
    attemptId: string;
    channelGeneration: number;
    eventSeq: number;
    kind: "ready" | "interim" | "fallback" | "final" | "error";
    text?: string;
    channelLabel?: string;
    reasonCode?: string;
  }) => void;
}) {
  const audioFrames: number[] = [];
  let disposed = false;

  const emitDictation = (event: {
    attemptId: string;
    channelGeneration: number;
    eventSeq: number;
    kind: "ready" | "interim" | "fallback" | "final" | "error";
    text?: string;
    channelLabel?: string;
    reasonCode?: string;
  }) => {
    options?.onDictationEvent?.(event);
  };

  const bridge: DesktopAssistantHostBridgeLike = {
    ownerHostId: "host-win-1",
    async readVoiceSummary() {
      const available = options?.voiceAvailable ?? true;
      return {
        locale: "zh-CN",
        voiceSummary: {
          enabled: available,
          available,
          ...(available ? { primaryChannelLabel: "X-ASR Local" } : {}),
          fallbackCount: 0,
        },
        assistantPlacement: "top",
        alwaysOnTop: true,
        progressDetail: "compact",
        assistantEnabled: options?.assistantEnabled ?? true,
      };
    },
    hostPort: {
      async submitText(input) {
        if (input.mode !== "ask") return { status: "rejected", reasonCode: "mode_not_allowed" };
        options?.onSubmit?.(input.text, input.mode);
        return { status: "accepted", commandId: "cmd-ask-1" };
      },
      async navigate(input) {
        if (options?.onNavigate) return options.onNavigate(input.destination);
        return { accepted: true };
      },
      async stopExecution() {
        return { status: "accepted" };
      },
      async takeOverComputerUse(input) {
        options?.onTakeover?.(input.expectedTurnId);
        return { status: "accepted" };
      },
      async startDictation(input) {
        emitDictation({
          attemptId: input.attemptId,
          channelGeneration: 0,
          eventSeq: 0,
          kind: "ready",
          channelLabel: "X-ASR Local",
        });
      },
      async pushAudio(input) {
        audioFrames.push(input.seq);
      },
      async finishDictation(input) {
        options?.onDictationFinish?.(input.attemptId);
        emitDictation({
          attemptId: input.attemptId,
          channelGeneration: 0,
          eventSeq: 1,
          kind: "final",
          text: "离线语音识别结果",
        });
      },
      async cancelDictation() {},
    },
    dispose() {
      disposed = true;
    },
  };

  return { bridge, audioFrames, isDisposed: () => disposed };
}

test("late catalog reads cannot update a different assistant binding", async () => {
  const { bridge } = createMockBridge();
  const binding = {
    bindingId: "one",
    bindingGeneration: 1,
    workspacePath: "/fixture",
    workspaceKey: "/fixture",
    sessionId: "s",
    ownerHostId: "h",
    ownerWindowId: 1,
  };
  const coordinator = {
    getActiveBinding: () => ({ ...binding }),
    sendConfigSummary() {
      assert.fail("stale binding received a new model list");
    },
  };
  const pending = pushAssistantConfigSummary({ bridge, coordinator, nextRevision: 1 });
  binding.bindingGeneration++;
  assert.equal(await pending, false);
  const other = pushAssistantConfigSummary({ bridge, coordinator, nextRevision: 2 });
  binding.bindingId = "two";
  assert.equal(await other, false);
});

test("probeDesktopAssistantComponent validates real Rust binary offline and fails closed on missing/incompatible", async () => {
  const missing = await probeDesktopAssistantComponent({
    env: {},
    checkExecutable: async () => false,
  });
  assert.equal(missing.status.state, "missing");
  assert.equal(missing.binaryPath, null);

  const incompatible = await probeDesktopAssistantComponent({
    env: { LCODE_DIVE_BINARY_PATH: "/fake/lcode-dive" },
    checkExecutable: async () => true,
    runSelfCheck: async () => ({
      stdout: JSON.stringify({
        product: "lcode-dive",
        version: "0.1.0",
        protocol: "lcode-dive-bridge",
        protocolVersion: 1,
        hasExecutor: true,
        hasProviders: false,
        hasNativeInput: false,
        hasUpdater: false,
        offlineReady: true,
      }),
    }),
  });
  assert.equal(incompatible.status.state, "incompatible");
  assert.equal(incompatible.status.errorCode, "executor_boundary_violated");

  assert.ok(existsSync(RUST_BIN), `expected compiled lcode-dive binary at ${RUST_BIN}`);
  const live = await probeDesktopAssistantComponent({
    env: { LCODE_DIVE_BINARY_PATH: RUST_BIN },
  });
  assert.equal(live.status.state, "ready");
  assert.equal(live.status.protocolVersion, 1);
  assert.equal(live.status.hasExecutor, false);
  assert.equal(live.status.offlineReady, true);
  assert.equal(live.binaryPath, RUST_BIN);
});

test("summarizeVoiceAvailability enforces local downloaded + fresh probe + remote consent rules", () => {
  const summary = summarizeVoiceAvailability({
    voiceInputEnabled: true,
    channels: [
      {
        id: "ch-local",
        name: "X-ASR Local",
        kind: "local",
        enabled: true,
        allowAsFallback: true,
        remoteConsentAccepted: false,
        configRevision: 2,
        local: { modelId: "x-asr-480ms-punct-int8", revision: "480ms-punct-int8" },
        probe: { status: "passed", testedRevision: 2 },
      },
      {
        id: "ch-remote-no-consent",
        name: "Unconsented Remote",
        kind: "aiProvider",
        enabled: true,
        allowAsFallback: true,
        remoteConsentAccepted: false,
        configRevision: 1,
        probe: { status: "passed", testedRevision: 1 },
      },
    ],
    localModels: [
      {
        id: "x-asr-480ms-punct-int8",
        name: "X-ASR",
        engine: "sherpa-onnx",
        languages: "zh-CN / en",
        revision: "480ms-punct-int8",
        compressedSizeMb: 134,
        estimatedDiskMb: 320,
        status: "downloaded",
        progress: 100,
      },
    ],
  });
  assert.equal(summary.enabled, true);
  assert.equal(summary.available, true);
  assert.equal(summary.primaryChannelLabel, "X-ASR Local");
  assert.equal(summary.fallbackCount, 0);
});

test("P1 controller enforces local-only, grab-mic exclusion, offline dictation -> ask submit, single-hop voice nav & CUA takeover", async () => {
  const broadcasts: DesktopAssistantRuntimeSnapshot[] = [];
  const navigations: Array<{ windowId: number; event: DesktopAssistantNavigationEvent }> = [];
  const submitted: Array<{ text: string; mode: string }> = [];
  const takeovers: string[] = [];
  let notifyTakeover: ((event: CuaTakeoverState) => void) | undefined;

  let activeSpawn: SpawnAssistantBridgeOptions | null = null;
  const hostMessages: HostToAssistantMessage[] = [];
  let resolveExit!: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;

  const spawnProcess = (opts: SpawnAssistantBridgeOptions): AssistantBridgeTransport => {
    activeSpawn = opts;
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolvePromise) => {
        resolveExit = resolvePromise;
      },
    );
    queueMicrotask(() => {
      opts.onMessage({
        type: "assistant.hello",
        protocol: "lcode-dive-bridge",
        protocolVersion: 1,
        assistantVersion: "0.1.0",
        pid: 4242,
        nonce: opts.nonce,
        capabilities: ["draft", "progress", "voiceCapture", "takeover"],
      });
    });
    return {
      pid: 4242,
      exited,
      send(msg) {
        hostMessages.push(msg);
        return true;
      },
      async shutdown() {
        resolveExit({ code: 0, signal: null });
        opts.onExit({ code: 0, signal: null, expected: true });
      },
      kill() {
        resolveExit({ code: 1, signal: null });
        opts.onExit({ code: 1, signal: null, expected: true });
      },
    };
  };

  let mockBridge = createMockBridge({
    onSubmit: (text, mode) => submitted.push({ text, mode }),
    onTakeover: (turnId) => takeovers.push(turnId),
  });

  const controller = createDesktopAssistantMainController({
    logger: silentLogger,
    platform: "win32",
    readOverlayEnabled: async () => true,
    probeComponent: async () => ({
      binaryPath: "/verified/lcode-dive",
      status: {
        state: "ready",
        version: "0.1.0",
        protocolVersion: 1,
        expectedProtocolVersion: 1,
        binarySource: "workspace-build",
        offlineReady: true,
        hasExecutor: false,
        checkedAt: 100,
      },
      diagnostic: { timestamp: 100, category: "component", code: "component_ready" },
    }),
    attachLocalDesktopHost: (windowId) => ({
      ownerHostId: `host-win-${windowId}`,
      port: {} as never,
      detach() {},
    }),
    createHostBridge: ({ callbacks }) => {
      notifyTakeover = callbacks.onTakeoverState;
      mockBridge = createMockBridge({
        onSubmit: (text, mode) => submitted.push({ text, mode }),
        onTakeover: (turnId) => takeovers.push(turnId),
        onDictationEvent: callbacks.onDictationEvent,
        onNavigate: async (destination) =>
          callbacks.onNavigate({
            ownerWindowId: 1,
            destination: destination as DesktopAssistantNavigationEvent["destination"],
          }),
      });
      return mockBridge.bridge;
    },
    spawnProcess,
    focusAndNavigateWindow: (windowId, event) => {
      navigations.push({ windowId, event });
      return true;
    },
    broadcastState: (_ch, snap) => broadcasts.push(snap),
  });

  // 1. Standalone assistant runs in ~/.lcode/desktop-assistant even when the main window is on a remote SSH workspace.
  const remoteRes = await controller.openForWindow(1, {
    workspacePath: "/remote/app",
    workspaceIdentity: buildRemoteWorkspaceIdentity("/remote/app", {
      kind: "ssh",
      host: "example.com",
      port: 22,
      username: "dev",
    }),
    headless: true,
  });
  assert.equal(remoteRes.ok, true);
  assert.equal(remoteRes.reused, false);
  assert.ok(
    hostMessages.some(
      (m) => m.type === "host.configSummary" && m.modeCapabilities.ask && !m.modeCapabilities.act,
    ),
  );

  // 2. Switching main window to a local workspace reuses the standalone assistant without rebinding or dropping it.
  const openRes = await controller.openForWindow(1, {
    workspacePath: "/workspace/app",
    sessionId: "sess-local-1",
    headless: true,
  });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.reused, true);

  const snap = controller.getSnapshot();
  const bindingId = snap.bindingId!;
  const gen = snap.bindingGeneration;

  // 3. Grab-mic mutex: Window 1 holds lease -> Window 2 denied & Assistant receives busy (no preemption!).
  const w1Lease = controller.acquireMainWindowAudioLease(1, {
    leaseId: "lease-w1",
    attemptId: "a1",
  });
  assert.equal(w1Lease.granted, true);
  const w2Lease = controller.acquireMainWindowAudioLease(2, {
    leaseId: "lease-w2",
    attemptId: "a2",
  });
  assert.equal(w2Lease.granted, false);
  assert.equal(w2Lease.holder?.ownerKind, "main-window");

  activeSpawn!.onMessage({
    type: "assistant.dictationStart",
    requestId: "req-d-busy",
    bindingId,
    bindingGeneration: gen,
    attemptId: "att-busy",
    targetKey: "assistant:1",
  } satisfies AssistantToHostMessage);
  await new Promise((r) => setImmediate(r));
  assert.ok(
    hostMessages.some(
      (m) => m.type === "host.dictationEvent" && m.attemptId === "att-busy" && m.kind === "busy",
    ),
  );

  // Release Window 1 lease -> Assistant dictates offline local PCM -> final text returned.
  controller.releaseMainWindowAudioLease(1, { leaseId: "lease-w1" });
  activeSpawn!.onMessage({
    type: "assistant.dictationStart",
    requestId: "req-d-ok",
    bindingId,
    bindingGeneration: gen,
    attemptId: "att-ok",
    targetKey: "assistant:1",
  });
  await new Promise((r) => setImmediate(r));
  activeSpawn!.onMessage({
    type: "assistant.dictationAudio",
    bindingId,
    bindingGeneration: gen,
    attemptId: "att-ok",
    seq: 0,
    pcmBase64: Buffer.alloc(640).toString("base64"),
  });
  activeSpawn!.onMessage({
    type: "assistant.dictationFinish",
    requestId: "req-d-fin",
    bindingId,
    bindingGeneration: gen,
    attemptId: "att-ok",
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(mockBridge.audioFrames, [0]);
  assert.ok(
    hostMessages.some(
      (m) =>
        m.type === "host.dictationEvent" &&
        m.attemptId === "att-ok" &&
        m.kind === "final" &&
        m.text === "离线语音识别结果",
    ),
  );

  // 4. Submit in ask mode succeeds; act mode is rejected in P1.
  activeSpawn!.onMessage({
    type: "assistant.submit",
    requestId: "req-sub-ask",
    bindingId,
    bindingGeneration: gen,
    draftVersion: 2,
    text: "离线语音识别结果",
    mode: "ask",
  });
  activeSpawn!.onMessage({
    type: "assistant.submit",
    requestId: "req-sub-act",
    bindingId,
    bindingGeneration: gen,
    draftVersion: 2,
    text: "帮我点击按钮",
    mode: "act",
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(submitted, [{ text: "离线语音识别结果", mode: "ask" }]);
  assert.ok(
    hostMessages.some(
      (m) =>
        m.type === "host.submitAck" &&
        m.requestId === "req-sub-act" &&
        m.status === "rejected" &&
        m.reasonCode === "mode_not_allowed",
    ),
  );

  // 5. Unconfigured voice navigation jumps in one hop to settings.voice on originating window.
  activeSpawn!.onMessage({
    type: "assistant.navigate",
    requestId: "req-nav-voice",
    bindingId,
    bindingGeneration: gen,
    destination: "settings.voice",
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(navigations.length, 1);
  assert.equal(navigations[0]?.windowId, 1);
  assert.equal(navigations[0]?.event.destination, "settings.voice");

  const boundWorkspace = resolveStandaloneAssistantWorkspacePath();
  const boundSessionId = "draft-local-session";

  // 6. CUA operation state projects to assistant and takeover dispatches through originating Host.
  controller.onCuaOperationStateChanged({
    type: "cua-operation-state",
    active: true,
    sessionId: boundSessionId,
    turnId: "turn-cua-7",
    workspacePath: boundWorkspace,
  });
  // 真实小窗已绑定时复用同一进程。其他来源与旧回合的结束通知均不能影响当前显示。
  const overlay = { kind: "clickRipple", x: -22, y: 75, label: "点击" } as const;
  controller.onCuaOverlayEvent(
    {
      type: "cua-overlay-event",
      sessionId: boundSessionId,
      workspacePath: "/workspace/other",
      event: overlay,
    },
    1,
  );
  controller.onCuaOverlayEvent(
    {
      type: "cua-overlay-event",
      sessionId: boundSessionId,
      workspacePath: boundWorkspace,
      event: overlay,
    },
    2,
  );
  controller.onCuaOperationStateChanged({
    type: "cua-operation-state",
    active: false,
    sessionId: boundSessionId,
    turnId: "stale-turn",
    workspacePath: boundWorkspace,
  });
  assert.equal(controller.emitOverlayEvent(overlay, boundSessionId), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    hostMessages.filter((m) => m.type === "host.overlayEvent"),
    [{ type: "host.overlayEvent", bindingId, bindingGeneration: gen, seq: 1, event: overlay }],
  );
  activeSpawn!.onMessage({
    type: "assistant.takeOverComputerUse",
    requestId: "req-to-7",
    bindingId,
    bindingGeneration: gen,
    expectedTurnId: "turn-cua-7",
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(takeovers, ["turn-cua-7"]);
  const takeover = {
    schemaVersion: 1,
    source: "desktop-assistant",
    workspaceKey: boundWorkspace,
    sessionId: boundSessionId,
    turnId: "turn-cua-7",
    seq: 1,
    state: "stopping",
    occurredAt: 100,
  } as const;
  const shown = () =>
    hostMessages.filter((m) => m.type === "host.overlayEvent").map((m) => m.event);
  notifyTakeover!({ ...takeover, turnId: "stale" });
  assert.deepEqual(shown(), [overlay]);
  assert.equal(controller.emitOverlayEvent(overlay, takeover.sessionId), true);
  notifyTakeover!(takeover);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(shown(), [overlay, { kind: "clear" }]);
  assert.equal(controller.emitOverlayEvent(overlay, takeover.sessionId), false);
  controller.onCuaOperationStateChanged({
    type: "cua-operation-state",
    active: true,
    sessionId: takeover.sessionId,
    turnId: "turn-cua-8",
    workspacePath: takeover.workspaceKey,
  });
  assert.equal(controller.emitOverlayEvent(overlay, takeover.sessionId), true);
  notifyTakeover!({ ...takeover, state: "released", seq: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(shown(), [overlay, { kind: "clear" }, overlay]);
  assert.equal(controller.getSnapshot().takeoverState, null);

  // 7. Switching main window session and re-opening reuses the single standalone instance without interrupting active CUA.
  const reused = await controller.openForWindow(1, {
    workspacePath: "/workspace/app",
    sessionId: "sess-local-2",
    headless: true,
  });
  assert.equal(reused.ok, true);
  assert.equal(reused.reused, true);
  assert.equal(controller.getSnapshot().activeCuaTurnId, "turn-cua-8");
  assert.equal(controller.emitOverlayEvent(overlay, "sess-local-1"), false);
  assert.ok(broadcasts.length > 0);

  await controller.shutdown();
  assert.equal(mockBridge.isDisposed(), true);
});
