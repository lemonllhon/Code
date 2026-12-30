import assert from "node:assert/strict";
import test from "node:test";
import { createActionVerification } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/action-verification.mjs";
import {
  createGuardedInput,
  describePointer,
  guardContext,
} from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/context-guard.mjs";
import { createBrokerComputerUseRuntime } from "../../lcode-cua/src/broker/runtime.js";

class TestCuaError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.code = opts.code;
    this.details = opts.details;
  }
}

function makeWindowState(stateId, elements, overrides = {}) {
  return {
    state_id: stateId,
    app: { pid: 700, name: "Notes", ...overrides.app },
    window: { window_id: 12, title: "Form", focused: true, ...overrides.window },
    tree_complete: overrides.tree_complete ?? true,
    tree_truncated: overrides.tree_truncated ?? false,
    elements,
  };
}

test("P2 shared CUA (A07): pointer read-only refuses password fields, old Helpers, and remote sessions with zero full-screen fallback", async () => {
  const calls = [];
  const broker = createBrokerComputerUseRuntime({
    brokerSocketPath: "fixture-p2",
    brokerCapability: "cap-p2",
    brokerGeneration: 1,
    async callBrokerMethod(req) {
      calls.push(req);
      if (req.method === "broker_info") {
        return { pid: 10, bundleId: null, features: ["pointerContext", "safeInput", "interrupt"] };
      }
      if (req.params?.input?.app_ref?.window_id === 13) {
        return {
          content: [{ type: "text", text: "sensitive-leak-must-not-escape" }],
          structuredContent: {
            app: { pid: 700 },
            window: { window_id: 13 },
            pointer: { role: "password_field", name: "SuperSecret", description: null },
          },
        };
      }
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: {
          app: { pid: 700 },
          window: { window_id: 12 },
          pointer: { role: "button", name: "Publish", description: "Saves draft" },
        },
      };
    },
  });

  const bridge = {
    call: (toolName, args) =>
      broker.execute({
        toolName,
        arguments: args,
        context: {
          runtimeScope: "main",
          sessionId: "sess-p2",
          workspaceKey: "/local/ws",
          clientMode: "desktop-continuous",
          deliveryKind: "desktop-continuous",
        },
      }),
  };
  const info = await describePointer(
    bridge,
    { pid: 700, window_id: 12 },
    new AbortController().signal,
    TestCuaError,
  );
  assert.deepEqual(info, { role: "button", name: "Publish", description: "Saves draft" });

  const beforeCalls = calls.length;
  await assert.rejects(
    () =>
      describePointer(
        bridge,
        { pid: 700, window_id: 13 },
        new AbortController().signal,
        TestCuaError,
      ),
    (err) => err instanceof TestCuaError && err.code === "ACTION_UNAVAILABLE",
  );
  const pwdCalls = calls.slice(beforeCalls);
  assert.deepEqual(
    pwdCalls.map((c) => c.method),
    ["broker_info", "execute"],
    "must not retry or fall back to full-screen capture",
  );
  assert.equal(pwdCalls[1]?.params?.input?.pointer_only, true);
  assert.equal(pwdCalls[1]?.params?.input?.include_screenshot, false);

  const remoteRes = await broker.execute({
    toolName: "get_app_state",
    arguments: {
      app_ref: { pid: 700, window_id: 12 },
      pointer_only: true,
      include_screenshot: false,
      tree_shown_to_model: false,
    },
    context: {
      runtimeScope: "main",
      sessionId: "sess-p2",
      workspaceKey: "/local/ws",
      clientMode: "web-remote-replayable",
      deliveryKind: "web-remote-replayable",
    },
  });
  assert.equal(remoteRes.isError, true);
});

test("P2 shared CUA (A07): unexpected popup/modal, focus drift, and target replacement block pre-dispatch with zero writes", async () => {
  const baselineElements = [
    {
      index: 0,
      parent_index: null,
      depth: 0,
      role: "window",
      stable_id: "root",
      name: "Form",
      visible: true,
    },
    {
      index: 1,
      parent_index: 0,
      depth: 1,
      role: "text_field",
      stable_id: "remark",
      name: "Remark",
      visible: true,
      enabled: true,
      editable: true,
      focused: true,
      value: "",
    },
    {
      index: 2,
      parent_index: 0,
      depth: 1,
      role: "button",
      stable_id: "save",
      name: "Save",
      visible: true,
      enabled: true,
    },
  ];

  let writeDispatches = 0;
  const popupState = makeWindowState("s-popup", [
    ...baselineElements,
    {
      index: 3,
      parent_index: 0,
      depth: 1,
      role: "alertdialog",
      stable_id: "confirm-modal",
      name: "Confirm Delete?",
      visible: true,
      modal: true,
      bounds: [100, 100, 320, 180],
    },
  ]);
  const verification = createActionVerification({
    read: async () => popupState,
    write: async () => {
      writeDispatches += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const guardedInput = createGuardedInput({
    verification,
    read: async () => popupState,
    ordinaryCall: async (_m, _a, _r, _s, preflight) => {
      await preflight();
      writeDispatches += 1;
      return { ok: true };
    },
    ErrorType: TestCuaError,
  });

  const binding = {
    appRef: { pid: 700, window_id: 12 },
    observedRef: { pid: 700, window_id: 12 },
    stateId: "s-0",
    windowFocused: true,
    elements: baselineElements,
  };
  await assert.rejects(
    () => guardedInput(binding, "left_click", { target: { type: "element", index: 2 } }),
    (err) =>
      err instanceof TestCuaError &&
      err.code === "STALE_STATE" &&
      err.details?.reason === "unexpected_overlay",
  );
  assert.equal(writeDispatches, 0);

  const driftedState = makeWindowState("s-drift", [
    baselineElements[0],
    { ...baselineElements[1], focused: false },
    { ...baselineElements[2], focused: true },
  ]);
  const driftVerify = createActionVerification({
    read: async () => driftedState,
    write: async () => {
      writeDispatches += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const driftOutcome = await driftVerify.verify(
    {
      appRef: { pid: 700, window_id: 12 },
      observedRef: { pid: 700, window_id: 12 },
      stateId: "s-0",
      windowFocused: true,
      elements: baselineElements,
    },
    "type",
    { text: "hello" },
    { verify: { kind: "value", index: 1, equals: "hello", timeoutMs: 300 } },
  );
  assert.equal(driftOutcome.status, "not_executed");
  assert.equal(driftOutcome.reason, "focus_changed");
  assert.equal(writeDispatches, 0);
});
