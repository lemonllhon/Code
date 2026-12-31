import assert from "node:assert/strict";
import test from "node:test";
import {
  clampAssistantBoundsToDisplays,
  validateCommittedAssistantBounds,
} from "./desktopAssistantDisplayBounds.js";
import { ensureBridgeAgentV4Handshake } from "./desktopAssistantHostBridgeHelpers.js";
import { dispatchAssistantModeSubmission } from "./desktopAssistantModeSubmission.js";
import { resolveDesktopAssistantPlatformCapabilities } from "./desktopAssistantPlatformCapabilities.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";

test("A11 multi-screen bounds clamp negative secondary monitor coords and recover to primary when display is unplugged", () => {
  const primaryDisplay = {
    id: "primary-1",
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    primary: true,
  };
  const leftDisplay = {
    id: "left-2",
    workArea: { x: -1440, y: 0, width: 1440, height: 900 },
    primary: false,
  };
  const dualDisplays = [primaryDisplay, leftDisplay];

  // Valid position on negative-coordinate left secondary display stays on left-2.
  const onLeft = clampAssistantBoundsToDisplays(
    { x: -900, y: 120, width: 468, height: 196, displayId: "left-2" },
    dualDisplays,
    { placement: "floating" },
  );
  assert.equal(onLeft.recovered, false);
  assert.equal(onLeft.bounds.displayId, "left-2");
  assert.equal(onLeft.bounds.x, -900);

  // Unplugging left-2 recovers cleanly into primary-1 visible workArea.
  const recovered = clampAssistantBoundsToDisplays(onLeft.bounds, [primaryDisplay], {
    placement: "floating",
  });
  assert.equal(recovered.recovered, true);
  assert.equal(recovered.reason, "display_removed");
  assert.equal(recovered.bounds.displayId, "primary-1");
  assert.ok(recovered.bounds.x >= 0 && recovered.bounds.x + recovered.bounds.width <= 1920);
  assert.ok(recovered.bounds.y >= 0 && recovered.bounds.y + recovered.bounds.height <= 1040);

  // Out-of-bounds drag commit is clamped strictly within live display workArea.
  const clamped = validateCommittedAssistantBounds({ x: 5000, y: -500, width: 468, height: 196 }, [
    primaryDisplay,
  ]);
  assert.equal(clamped.displayId, "primary-1");
  assert.ok(clamped.x >= 0 && clamped.x + clamped.width <= 1920);
  assert.ok(clamped.y >= 0 && clamped.y + clamped.height <= 1040);
});

test("A11 cross-platform capability matrix surfaces explicit degradation reasons on Windows, macOS, Linux X11, and Linux Wayland", () => {
  const winReady = resolveDesktopAssistantPlatformCapabilities({
    platform: "win32",
    arch: "x64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: true,
      pointerContextAvailable: true,
    },
    shortcutsStatus: { summonRegistered: true, voiceRegistered: true, takeoverRegistered: true },
  });
  assert.equal(winReady.nativeWindowSupported, true);
  assert.equal(winReady.pointerReadOnlySupported, true);
  assert.equal(winReady.displayServer, "win32");
  assert.ok(!winReady.degradationReasons.includes("shortcut_conflict"));

  const macDeniedScreen = resolveDesktopAssistantPlatformCapabilities({
    platform: "darwin",
    arch: "arm64",
    env: {},
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: false,
      pointerContextAvailable: false,
    },
    macPermissions: { accessibility: "granted", screenRecording: "denied" },
    shortcutsStatus: { summonRegistered: false, voiceRegistered: true, takeoverRegistered: true },
  });
  assert.equal(macDeniedScreen.pointerReadOnlySupported, false);
  assert.ok(macDeniedScreen.degradationReasons.includes("screen_recording_denied"));
  assert.ok(macDeniedScreen.degradationReasons.includes("shortcut_conflict"));
  assert.ok(macDeniedScreen.degradationReasons.includes("native_window_unavailable"));

  const linuxX11Legacy = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "x64",
    env: { XDG_SESSION_TYPE: "x11", DISPLAY: ":0" },
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: false,
      permissionsReady: true,
      pointerContextAvailable: false,
    },
  });
  assert.equal(linuxX11Legacy.displayServer, "x11");
  assert.equal(linuxX11Legacy.alwaysOnTopSupported, true);
  assert.equal(linuxX11Legacy.pointerReadOnlySupported, false);
  assert.ok(linuxX11Legacy.degradationReasons.includes("helper_legacy_incompatible"));

  const linuxWayland = resolveDesktopAssistantPlatformCapabilities({
    platform: "linux",
    arch: "x64",
    env: { XDG_SESSION_TYPE: "wayland", WAYLAND_DISPLAY: "wayland-0" },
    componentState: "ready",
    cuaCapabilities: {
      cuaEnabled: true,
      helperCompatible: true,
      permissionsReady: true,
      pointerContextAvailable: true,
    },
  });
  assert.equal(linuxWayland.displayServer, "wayland");
  assert.equal(linuxWayland.alwaysOnTopSupported, false);
  assert.equal(linuxWayland.pointerReadOnlySupported, false);
  assert.ok(linuxWayland.degradationReasons.includes("wayland_pointer_restricted"));
  assert.ok(linuxWayland.degradationReasons.includes("wayland_positioning_restricted"));
});

test("V4 bridge handshake binds one clientId and auto-creates real session before sendText on draft workspaces", async () => {
  const trace: string[] = [];
  let boundClientId: string | null = null;
  let handshakeReady = false;
  const commands: Array<{ type: string; clientId: string; sessionId: string | null }> = [];
  const createdSessions: string[] = [];

  const agentService = {
    async helloConversationV4() {
      trace.push("hello");
      return { kind: "hello", protocolVersion: 3, clientMode: "desktop-continuous" };
    },
    async initializeConversationV4(payload: { clientId: string }) {
      trace.push("init");
      boundClientId = payload.clientId;
      handshakeReady = true;
    },
    async sendConversationCommandV4(req: {
      envelope: { type: string; clientId: string; sessionId: string | null };
    }) {
      assert.equal(handshakeReady, true, "handshake must complete before any V4 command");
      assert.equal(
        req.envelope.clientId,
        boundClientId,
        "every V4 command must reuse the handshake-bound clientId",
      );
      commands.push({
        type: req.envelope.type,
        clientId: req.envelope.clientId,
        sessionId: req.envelope.sessionId,
      });
      if (req.envelope.type === "createSession") {
        return {
          commandId: "cmd-create",
          status: "accepted" as const,
          revisionAtDecision: 1,
          result: { type: "createSession" as const, sessionId: "sess-real-001" },
        };
      }
      return { commandId: "cmd-send", status: "accepted" as const, revisionAtDecision: 2 };
    },
  };

  const clientId = "desktop-assistant-bound-1";
  const res = await dispatchAssistantModeSubmission({
    agentService: agentService as never,
    cuaPermissionService: {} as never,
    targetStore: createDesktopAssistantTargetPreviewStore(),
    workspacePath: "/local/project",
    sessionId: "draft-local-session",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-draft-1",
    clientId,
    ensureReady: () => ensureBridgeAgentV4Handshake({ agentService, clientId }),
    onSessionCreated: (id) => {
      createdSessions.push(id);
    },
    text: "帮我整理一下今天的工作",
    mode: "ask",
  });

  assert.equal(res.status, "accepted");
  assert.deepEqual(trace, ["hello", "init"]);
  assert.deepEqual(createdSessions, ["sess-real-001"]);
  assert.deepEqual(commands, [
    { type: "createSession", clientId, sessionId: null },
    { type: "sendText", clientId, sessionId: "sess-real-001" },
  ]);
});

test("a stale draft creation never dispatches text after the original binding was replaced", async () => {
  const commands: string[] = [];
  const res = await dispatchAssistantModeSubmission({
    agentService: {
      async sendConversationCommandV4({ envelope }: { envelope: { type: string } }) {
        commands.push(envelope.type);
        return {
          commandId: "create-ack",
          status: "accepted",
          result: { type: "createSession", sessionId: "stale-session" },
        };
      },
    } as never,
    cuaPermissionService: {} as never,
    targetStore: createDesktopAssistantTargetPreviewStore(),
    workspacePath: "/project",
    sessionId: "draft-local-session",
    bindingId: "old",
    bindingGeneration: 1,
    requestId: "request",
    onSessionCreated: () => false,
    text: "查看设置",
    mode: "ask",
  });
  assert.deepEqual(commands, ["createSession"]);
  assert.equal(res.status, "rejected");
  assert.equal(res.reasonCode, "stale_generation");
});
