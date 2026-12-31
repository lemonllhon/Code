import assert from "node:assert/strict";
import test from "node:test";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import { classifyAutoAssistantIntent } from "./desktopAssistantAutoRouter.js";
import { createDesktopAssistantDictationRelay } from "./desktopAssistantDictationRelay.js";
import { resolveBridgeApprovalViaV4 } from "./desktopAssistantHostBridgeHelpers.js";
import {
  createDesktopAssistantMessageRouter,
  type ActiveBindingState,
} from "./desktopAssistantMessageRouter.js";
import { dispatchAssistantModeSubmission } from "./desktopAssistantModeSubmission.js";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

test("V2 Phase 1: auto intent router classifies pointer look, desktop act, and general chat", () => {
  assert.deepEqual(
    classifyAutoAssistantIntent("解释一下我鼠标指着的这个按钮", { look: true, act: true }),
    {
      effectiveMode: "look",
      preferPointer: true,
      allowAppLaunchWithoutWindow: false,
      keepFullSessionTools: false,
    },
  );
  assert.deepEqual(
    classifyAutoAssistantIntent("打开计算器算 12 加 34", { look: true, act: true }),
    {
      effectiveMode: "act",
      preferPointer: false,
      allowAppLaunchWithoutWindow: true,
      keepFullSessionTools: true,
    },
  );
  assert.deepEqual(
    classifyAutoAssistantIntent("什么是 TypeScript 泛型？", { look: true, act: true }),
    {
      effectiveMode: "ask",
      preferPointer: false,
      allowAppLaunchWithoutWindow: false,
      keepFullSessionTools: true,
    },
  );
});

test("V2 Phase 1: smooth auto pointer Q&A resolves pointer control and still fails closed on password fields", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const fakeAgent = {
    async sendConversationCommandV4(params: { envelope: Record<string, unknown> }) {
      sent.push(params.envelope);
      return { status: "accepted" as const, commandId: "cmd-auto-1" };
    },
  } as unknown as ILCodeAgentService;

  let protectedMode = false;
  const fakeCua = {
    async listTargetWindows() {
      return {
        ok: true as const,
        pointerContextAvailable: true,
        windows: [
          {
            pid: 512,
            windowId: 10,
            appDisplayName: "Settings",
            windowTitle: "Account",
            focused: true,
          },
        ],
      };
    },
    async readConfirmedTargetScope(_ws: string, _id: string | undefined, req: { scope: string }) {
      if (protectedMode) return { ok: false as const, reason: "protected_field" as const };
      return {
        ok: true as const,
        appDisplayName: "Settings",
        windowTitle: "Account",
        scope: req.scope as "pointer",
        scopeSummary: 'Settings · button "Save"',
        contextText: 'Pointer control: role=button, name="Save"',
      };
    },
  } as unknown as ICuaPermissionService;

  const store = createDesktopAssistantTargetPreviewStore();

  // Normal pointer question auto-resolves without pre-submit 3-click preview ceremony.
  const okRes = await dispatchAssistantModeSubmission({
    agentService: fakeAgent,
    cuaPermissionService: fakeCua,
    targetStore: store,
    workspacePath: "/workspace/app",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-auto-look",
    text: "这个按钮是什么？",
    mode: "auto",
    autoResolveTarget: true,
    pointerRequested: true,
    modeCapabilities: { ask: true, look: true, act: true },
  });
  assert.equal(okRes.status, "accepted");
  const payload = sent[0]?.payload as { text?: string; toolDisallowlist?: string[] };
  assert.match(payload.text ?? "", /Pointer control: role=button/);
  assert.deepEqual(payload.toolDisallowlist, ["*"]);

  // Password field STILL fails closed even in smooth auto mode!
  protectedMode = true;
  const blocked = await dispatchAssistantModeSubmission({
    agentService: fakeAgent,
    cuaPermissionService: fakeCua,
    targetStore: store,
    workspacePath: "/workspace/app",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-auto-pwd",
    text: "这个输入框里写了什么？",
    mode: "auto",
    autoResolveTarget: true,
    pointerRequested: true,
    modeCapabilities: { ask: true, look: true, act: true },
  });
  assert.deepEqual(blocked, { status: "rejected", reasonCode: "protected_field" });
});

test("V2 Phase 1: inline resolveApproval routes via priority lane to V4 resolveInteraction", async () => {
  const sentMessages: HostToAssistantMessage[] = [];
  const v4Envelopes: Array<Record<string, unknown>> = [];
  let handshakeCount = 0;

  const fakeAgent = {
    async sendConversationCommandV4(params: { envelope: Record<string, unknown> }) {
      v4Envelopes.push(params.envelope);
      return { status: "accepted" as const, commandId: "cmd-res-1" };
    },
  } as unknown as ILCodeAgentService;

  const activeBinding: ActiveBindingState = {
    bindingId: "bind-v2",
    bindingGeneration: 1,
    ownerWindowId: 1,
    ownerHostId: "window-host-1",
    workspacePath: "/workspace/app",
    workspaceKey: "/workspace/app",
    sessionId: "sess-v2",
    workspaceDisplayName: "app",
    sessionDisplayName: "Main",
    modeCapabilities: { ask: true, look: true, act: true },
    hostAlive: true,
    progressSeq: 0,
    seenRequests: new Map(),
  };

  const hostPort = {
    async submitText() {
      return { status: "accepted" as const };
    },
    async stopExecution() {
      return { status: "accepted" as const };
    },
    async takeOverComputerUse() {
      return { status: "accepted" as const };
    },
    async resolveApproval(input: {
      workspacePath: string;
      workspaceIdentity?: string;
      sessionId: string;
      interactionId: string;
      decision: "allowOnce" | "deny";
      optionId?: string;
    }) {
      return resolveBridgeApprovalViaV4({
        agentService: fakeAgent,
        clientId: "desktop-assistant-fixed",
        getPendingApproval: () => ({
          interactionId: "int-perm-9",
          allowOnceOptionId: "allow_once",
          denyOptionId: "deny",
        }),
        ensureReady: async () => {
          handshakeCount += 1;
        },
        ...input,
      });
    },
    async navigate() {
      return { accepted: true };
    },
    async startDictation() {},
    async pushAudio() {},
    async finishDictation() {},
    async cancelDictation() {},
  };

  const lease = createLocalAudioCaptureLease();
  const router = createDesktopAssistantMessageRouter({
    hostPort,
    dictation: createDesktopAssistantDictationRelay({
      assistantHolderId: "assistant-1",
      captureLease: lease,
      port: hostPort,
      send: (m) => sentMessages.push(m),
      sendError: () => {},
      isBindingCurrent: () => true,
    }),
    getBinding: () => activeBinding,
    getExpectedNonce: () => "nonce-1",
    isHandshakeComplete: () => true,
    markHandshakeComplete: () => {},
    matchesActiveBinding: (id, gen) => id === "bind-v2" && gen === 1,
    send: (m) => sentMessages.push(m),
    sendError: () => {},
  });

  router({
    type: "assistant.resolveApproval",
    requestId: "req-appr-inline-1",
    bindingId: "bind-v2",
    bindingGeneration: 1,
    interactionId: "int-perm-9",
    decision: "allowOnce",
    optionId: "allow_once",
  });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(handshakeCount, 1);
  assert.equal(v4Envelopes.length, 1);
  assert.equal(v4Envelopes[0]?.type, "resolveInteraction");
  assert.deepEqual(v4Envelopes[0]?.payload, {
    interactionId: "int-perm-9",
    answer: { optionId: "allow_once", action: "accept" },
  });
  assert.equal(sentMessages[0]?.type, "host.controlAck");
  if (sentMessages[0]?.type === "host.controlAck") {
    assert.equal(sentMessages[0].controlKind, "resolveApproval");
    assert.equal(sentMessages[0].status, "accepted");
  }
});

test("inline approval requires both current permission options and revalidates after handshake", async () => {
  const commands: unknown[] = [];
  const pending = { interactionId: "current", allowOnceOptionId: "yes", denyOptionId: "no" };
  const input = {
    agentService: {
      async sendConversationCommandV4(cmd: unknown) {
        commands.push(cmd);
        return { status: "accepted" };
      },
    } as never,
    clientId: "test",
    workspacePath: "/local/app",
    sessionId: "session",
    ensureReady: async () => {},
    interactionId: "current",
    decision: "allowOnce" as const,
    optionId: "yes",
    getPendingApproval: () => pending,
  };
  for (const override of [
    { getPendingApproval: () => undefined },
    { getPendingApproval: () => ({ interactionId: "current" }) },
    { getPendingApproval: () => ({ interactionId: "current", allowOnceOptionId: "yes" }) },
    { getPendingApproval: () => ({ ...pending, denyOptionId: "yes" }) },
    { interactionId: "stale" },
    { optionId: undefined },
    { optionId: "no" },
    { decision: "deny" as const },
  ]) {
    const result = await resolveBridgeApprovalViaV4({ ...input, ...override });
    assert.notEqual(result.status, "accepted");
  }
  const changed = await resolveBridgeApprovalViaV4({
    ...input,
    ensureReady: async () => {
      pending.interactionId = "replaced";
    },
  });
  assert.notEqual(changed.status, "accepted");
  assert.equal(commands.length, 0);
  pending.interactionId = "current";
  const denied = await resolveBridgeApprovalViaV4({ ...input, decision: "deny", optionId: "no" });
  assert.equal(denied.status, "accepted");
  assert.equal(commands.length, 1);
});
