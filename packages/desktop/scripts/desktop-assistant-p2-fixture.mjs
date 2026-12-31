import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopAssistantMainController } from "../src/main/desktop-assistant/desktopAssistantMainController.ts";
import {
  dispatchAssistantModeSubmission,
  handleAssistantTargetPreviewRequest,
} from "../src/main/desktop-assistant/desktopAssistantModeSubmission.ts";
import { createDesktopAssistantTargetPreviewStore } from "../src/main/desktop-assistant/desktopAssistantTargetPreviewStore.ts";
import { createDesktopAssistantSessionProjection } from "../src/main/desktop-assistant/desktopAssistantSessionProjection.ts";
import {
  progressFrames,
  runningControl,
} from "../src/main/desktop-assistant/testing/progressFrames.ts";

export async function createP2Harness(t, windows) {
  const workspace = await mkdtemp(join(tmpdir(), "dive-standalone-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const sentV4Commands = [];
  const navigations = [];
  const assistantInbox = [];
  const targetStore = createDesktopAssistantTargetPreviewStore();
  const state = {
    workspace,
    pointerReadMode: "password",
    frameListener: null,
    frames: null,
    hostCallbacks: null,
    emit: null,
  };
  const liveWindows = windows ?? [
    {
      pid: 4321,
      windowId: 12,
      appDisplayName: "Notes",
      windowTitle: "Remark Form",
      focused: true,
    },
  ];
  const cuaPermissionService = {
    async probeAssistantCapabilities() {
      return {
        cuaEnabled: true,
        helperCompatible: true,
        permissionsReady: true,
        pointerContextAvailable: false,
      };
    },
    async listTargetWindows() {
      return { ok: true, windows: liveWindows, pointerContextAvailable: true };
    },
    async readConfirmedTargetScope() {
      if (state.pointerReadMode === "password") return { ok: false, reason: "protected_field" };
      return {
        ok: true,
        appDisplayName: "Notes",
        windowTitle: "Remark Form",
        scope: "pointer",
        scopeSummary: "Notes · button ExplainMe",
        contextText: 'Pointer control (read-only): role=button, name="Publish"',
      };
    },
  };
  const agentService = {
    onDynamicConversationFrame() {
      return (cb) => {
        state.frameListener = cb;
        return { dispose() {} };
      };
    },
    async subscribeConversationV4({ sessionId }) {
      state.frames = progressFrames(state.frameListener, sessionId, "sub-p2-e2e");
      state.frames.snapshot([], null, {
        ...runningControl,
        phase: "draft",
        activeWorks: [],
        canStop: false,
        stopState: "idle",
      });
      return { ack: { subscriptionId: "sub-p2-e2e", mode: "snapshot", logEpoch: "epoch-1" } };
    },
    async unsubscribeConversationV4() {},
    async sendConversationCommandV4(params) {
      sentV4Commands.push(params);
      return {
        commandId: params.envelope.commandId,
        ...(params.envelope.type === "createSession"
          ? { result: { type: "createSession", sessionId: "sess-p2-1" } }
          : {}),
        status: "accepted",
        revisionAtDecision: 1,
      };
    },
  };
  const controller = createDesktopAssistantMainController({
    env: { LCODE_DESKTOP_ASSISTANT_WORKSPACE: workspace },
    logger: { info() {}, warn() {}, error() {} },
    probeComponent: async () => ({
      binaryPath: "fake-lcode-dive",
      status: {
        state: "ready",
        version: "0.3.0",
        protocolVersion: 1,
        expectedProtocolVersion: 1,
        binarySource: "workspace-build",
        offlineReady: true,
        hasExecutor: false,
        checkedAt: 1,
      },
      diagnostic: { timestamp: 1, category: "component", code: "ready" },
    }),
    attachLocalDesktopHost: (id) => ({ ownerHostId: `host-${id}`, port: {}, detach() {} }),
    createHostBridge: ({ attachment, callbacks }) => {
      state.hostCallbacks = callbacks;
      const projection = createDesktopAssistantSessionProjection({
        agentService,
        onUpdate: (u) => callbacks.onSessionProgress?.(u),
      });
      return {
        ownerHostId: attachment.ownerHostId,
        async readVoiceSummary() {
          return {
            locale: "zh-CN",
            voiceSummary: {
              enabled: true,
              available: true,
              primaryChannelLabel: "X-ASR",
              fallbackCount: 0,
            },
            computerUseCapabilities: {
              cuaEnabled: true,
              helperCompatible: true,
              permissionsReady: true,
              pointerContextAvailable: true,
            },
            assistantPlacement: "top",
            alwaysOnTop: true,
            progressDetail: "compact",
            assistantEnabled: true,
          };
        },
        watchSession: (t) => void projection.watch(t),
        stopWatchingSession: () => projection.stop(),
        dispose: () => projection.stop(),
        hostPort: {
          requestTargetPreview: (i) =>
            handleAssistantTargetPreviewRequest({
              cuaPermissionService,
              targetStore,
              locale: "zh-CN",
              requestedScope: i.scope,
              ...i,
            }),
          submitText: (i) =>
            dispatchAssistantModeSubmission({
              onSessionCreated: (sessionId) => callbacks.onSessionCreated({ ...i, sessionId }),
              agentService,
              cuaPermissionService,
              targetStore,
              ...i,
            }),
          navigate: (i) => {
            const p = i.destination === "approval" ? projection.getPendingApproval() : undefined;
            return callbacks.onNavigate({ ...i, ...(p ? { interactionId: p.interactionId } : {}) });
          },
          stopExecution: async (i) => {
            sentV4Commands.push({ type: "stop", ...i });
            return { status: "accepted" };
          },
          takeOverComputerUse: async (i) => {
            sentV4Commands.push({ type: "takeOverComputerUse", ...i });
            return { status: "accepted" };
          },
          startDictation: async () => {},
          pushAudio: async () => {},
          finishDictation: async () =>
            callbacks.onDictationEvent?.({
              attemptId: "att-1",
              channelGeneration: 0,
              eventSeq: 1,
              kind: "final",
              text: "解释一下这个按钮",
              channelLabel: "X-ASR",
            }),
          cancelDictation: async () => {},
        },
      };
    },
    spawnProcess: ({ nonce, onMessage }) => {
      state.emit = onMessage;
      queueMicrotask(() =>
        onMessage({
          type: "assistant.hello",
          protocol: "lcode-dive-bridge",
          protocolVersion: 1,
          assistantVersion: "0.3.0",
          pid: 9999,
          nonce,
          capabilities: ["draft", "progress", "voiceCapture", "takeover", "pointerReadOnly"],
        }),
      );
      return {
        pid: 9999,
        send: (m) => {
          assistantInbox.push(m);
          return true;
        },
        shutdown: async () => {},
        exited: new Promise(() => {}),
      };
    },
    focusAndNavigateWindow: (windowId, event) => {
      navigations.push({ windowId, event });
      return true;
    },
    broadcastState() {},
  });
  return { controller, sentV4Commands, navigations, assistantInbox, state };
}
