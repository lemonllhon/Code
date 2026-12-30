import assert from "node:assert/strict";
import test from "node:test";
import type { ICuaPermissionService, ILCodeAgentService } from "@lcode/services";
import { createDesktopAssistantTargetPreviewStore } from "./desktopAssistantTargetPreviewStore.js";
import {
  dispatchAssistantModeSubmission,
  handleAssistantTargetPreviewRequest,
} from "./desktopAssistantModeSubmission.js";
import {
  createDesktopAssistantSessionProjection,
  type ProjectedSessionProgressUpdate,
} from "./desktopAssistantSessionProjection.js";

test("TargetPreviewStore enforces binding generation, TTL, mode match, protected-field block, and single-use consumption", () => {
  let clock = 1_000;
  const store = createDesktopAssistantTargetPreviewStore({ ttlMs: 500, now: () => clock });
  const target = store.issue({
    bindingId: "bind-1",
    bindingGeneration: 2,
    mode: "look",
    pid: 400,
    windowId: 7,
    appDisplayName: "Notes",
    windowTitle: "Draft",
    scope: "pointer",
    scopeSummary: "Notes · pointer",
    dataSentToModelSummary: "read-only",
    protectedField: false,
  });

  // Wrong binding generation or mode is rejected without consuming valid ref.
  assert.deepEqual(
    store.validateAndConsume({
      refId: target.refId,
      bindingId: "bind-1",
      bindingGeneration: 1,
      mode: "look",
    }),
    { ok: false, reasonCode: "target_binding_mismatch" },
  );
  assert.deepEqual(
    store.validateAndConsume({
      refId: target.refId,
      bindingId: "bind-1",
      bindingGeneration: 2,
      mode: "act",
    }),
    { ok: false, reasonCode: "mode_mismatch" },
  );

  // Valid consume succeeds once, then replay is rejected.
  const first = store.validateAndConsume({
    refId: target.refId,
    bindingId: "bind-1",
    bindingGeneration: 2,
    mode: "look",
  });
  assert.equal(first.ok, true);
  assert.deepEqual(
    store.validateAndConsume({
      refId: target.refId,
      bindingId: "bind-1",
      bindingGeneration: 2,
      mode: "look",
    }),
    { ok: false, reasonCode: "target_expired" },
  );

  // Expired ref fails closed.
  const expiring = store.issue({
    bindingId: "bind-1",
    bindingGeneration: 2,
    mode: "act",
    pid: 400,
    windowId: 7,
    appDisplayName: "Notes",
    windowTitle: "Draft",
    scope: "windowSummary",
    scopeSummary: "Notes",
    dataSentToModelSummary: "act",
    protectedField: false,
  });
  clock += 600;
  assert.deepEqual(
    store.validateAndConsume({
      refId: expiring.refId,
      bindingId: "bind-1",
      bindingGeneration: 2,
      mode: "act",
    }),
    { ok: false, reasonCode: "target_expired" },
  );
});

test("ask/look/act mode submission enforces zero-tool isolation, password refusal, and pre-dispatch target verification", async () => {
  const sentCommands: Array<Record<string, unknown>> = [];
  const agentService = {
    async sendConversationCommandV4(params: Record<string, unknown>) {
      sentCommands.push(params);
      return {
        commandId: "cmd-1",
        status: "accepted",
        revisionAtDecision: 1,
      };
    },
  } as unknown as ILCodeAgentService;

  let windows = [
    { pid: 400, windowId: 7, appDisplayName: "Notes", windowTitle: "Remark Form", focused: true },
  ];
  let readResult: Awaited<
    ReturnType<NonNullable<ICuaPermissionService["readConfirmedTargetScope"]>>
  > = {
    ok: true,
    appDisplayName: "Notes",
    windowTitle: "Remark Form",
    scope: "pointer",
    scopeSummary: "Notes · button Submit",
    contextText: 'Pointer control (read-only): role=button, name="Publish"',
  };

  const cuaPermissionService = {
    async listTargetWindows() {
      return { ok: true as const, windows, pointerContextAvailable: true };
    },
    async readConfirmedTargetScope() {
      return readResult;
    },
  } as unknown as ICuaPermissionService;

  const store = createDesktopAssistantTargetPreviewStore();

  // 1. ask mode sends toolDisallowlist: ["*"] and requestedDelivery: "queue".
  const askRes = await dispatchAssistantModeSubmission({
    agentService,
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-ask",
    text: "纯文本问一问",
    mode: "ask",
  });
  assert.equal(askRes.status, "accepted");
  const askEnvelope = sentCommands[0]?.envelope as { payload: Record<string, unknown> };
  assert.deepEqual(askEnvelope.payload.toolDisallowlist, ["*"]);
  assert.equal(askEnvelope.payload.requestedDelivery, "queue");

  // 2. look mode requires preview confirmation, reads only after confirm, and still enforces ["*"].
  const lookPreview = await handleAssistantTargetPreviewRequest({
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    bindingId: "bind-1",
    bindingGeneration: 1,
    mode: "look",
    locale: "zh-CN",
    requestedScope: "pointer",
  });
  assert.equal(lookPreview.status, "ready");
  assert.ok(lookPreview.selectedTarget?.refId);

  const lookRes = await dispatchAssistantModeSubmission({
    agentService,
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-look",
    text: "解释一下这个按钮",
    mode: "look",
    targetRefId: lookPreview.selectedTarget!.refId,
  });
  assert.equal(lookRes.status, "accepted");
  const lookEnvelope = sentCommands[1]?.envelope as { payload: Record<string, unknown> };
  assert.deepEqual(lookEnvelope.payload.toolDisallowlist, ["*"]);
  assert.match(String(lookEnvelope.payload.text), /role=button/u);

  // 3. look mode on password/protected field refuses BEFORE calling model (0 new commands).
  const pwdPreview = await handleAssistantTargetPreviewRequest({
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    bindingId: "bind-1",
    bindingGeneration: 1,
    mode: "look",
    locale: "zh-CN",
    requestedScope: "pointer",
  });
  readResult = { ok: false, reason: "protected_field" };
  const pwdRes = await dispatchAssistantModeSubmission({
    agentService,
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-look-pwd",
    text: "读一下密码框",
    mode: "look",
    targetRefId: pwdPreview.selectedTarget!.refId,
  });
  assert.deepEqual(pwdRes, { status: "rejected", reasonCode: "protected_field" });
  assert.equal(sentCommands.length, 2, "protected field must never dispatch to model");

  // 4. act mode blocks pre-dispatch if target window closed/replaced (zero misclicks).
  const actPreview = await handleAssistantTargetPreviewRequest({
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    bindingId: "bind-1",
    bindingGeneration: 1,
    mode: "act",
    locale: "zh-CN",
  });
  windows = [];
  const staleAct = await dispatchAssistantModeSubmission({
    agentService,
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-act-stale",
    text: "填到备注栏，先别提交",
    mode: "act",
    targetRefId: actPreview.selectedTarget!.refId,
  });
  assert.deepEqual(staleAct, { status: "rejected", reasonCode: "target_changed" });
  assert.equal(sentCommands.length, 2);

  // 5. act mode with live target dispatches with queue delivery and NO yolo/approval bypass.
  windows = [
    { pid: 400, windowId: 7, appDisplayName: "Notes", windowTitle: "Remark Form", focused: true },
  ];
  const actPreview2 = await handleAssistantTargetPreviewRequest({
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    bindingId: "bind-1",
    bindingGeneration: 1,
    mode: "act",
    locale: "zh-CN",
  });
  const actOk = await dispatchAssistantModeSubmission({
    agentService,
    cuaPermissionService,
    targetStore: store,
    workspacePath: "/local/ws",
    sessionId: "sess-1",
    bindingId: "bind-1",
    bindingGeneration: 1,
    requestId: "req-act-ok",
    text: "把这段文字填到备注栏，先别提交",
    mode: "act",
    targetRefId: actPreview2.selectedTarget!.refId,
  });
  assert.equal(actOk.status, "accepted");
  const actEnvelope = sentCommands[2]?.envelope as { payload: Record<string, unknown> };
  assert.equal(
    actEnvelope.payload.mode,
    undefined,
    "must inherit session approval policy, never force yolo",
  );
  assert.equal(actEnvelope.payload.toolDisallowlist, undefined);
  assert.equal(actEnvelope.payload.requestedDelivery, "queue");
});

test("session projection streams pendingApproval and clears it once resolved in LCode", async () => {
  let listener: ((frame: unknown) => void) | undefined;
  let unsubscribed = 0;
  const agentService = {
    onDynamicConversationFrame() {
      return (cb: (frame: unknown) => void) => {
        listener = cb;
        return { dispose() {} };
      };
    },
    async subscribeConversationV4() {
      listener?.({
        sessionId: "sess-1",
        kind: "snapshot",
        snapshot: {
          control: { phase: "running", activeForegroundExecutionId: "exec-42" },
          pendingInteractions: [],
        },
      });
      return {
        ack: { subscriptionId: "sub-p2-1", mode: "snapshot", logEpoch: "epoch-1" },
      };
    },
    async unsubscribeConversationV4(params: { subscriptionId: string }) {
      assert.equal(params.subscriptionId, "sub-p2-1");
      unsubscribed += 1;
    },
  } as unknown as ILCodeAgentService;

  const updates: ProjectedSessionProgressUpdate[] = [];
  const projection = createDesktopAssistantSessionProjection({
    agentService,
    onUpdate: (u) => updates.push(u),
  });
  await projection.watch({ workspacePath: "/local/ws", sessionId: "sess-1" });
  assert.equal(updates.at(-1)?.phase, "running");
  assert.equal(updates.at(-1)?.activeForegroundExecutionId, "exec-42");

  // Pending permission interaction enters waitingApproval.
  listener?.({
    sessionId: "sess-1",
    kind: "delta",
    deltas: [
      {
        op: "state.updated",
        patch: {
          pendingInteractions: [
            {
              interactionId: "int-99",
              kind: "permission",
              anchorRowId: 3,
              createdAt: 1,
              payload: {
                kind: "permission",
                toolCallId: "tc-1",
                toolName: "ComputerUse",
                summary: "Type into Remark field in Notes",
                detail: {},
                options: [],
              },
            },
          ],
        },
      },
    ],
  });
  assert.equal(updates.at(-1)?.phase, "waitingApproval");
  assert.deepEqual(updates.at(-1)?.pendingApproval, {
    interactionId: "int-99",
    summary: "Type into Remark field in Notes",
    scopeDisplayName: "ComputerUse",
  });

  // Resolving in LCode clears pendingApproval immediately on both surfaces.
  listener?.({
    sessionId: "sess-1",
    kind: "delta",
    deltas: [
      {
        op: "state.updated",
        patch: {
          control: { phase: "idle", activeForegroundExecutionId: null },
          pendingInteractions: [],
        },
      },
    ],
  });
  assert.equal(updates.at(-1)?.phase, "idle");
  assert.equal(updates.at(-1)?.pendingApproval, undefined);

  projection.stop();
  assert.equal(unsubscribed, 1);
});
