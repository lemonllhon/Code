import assert from "node:assert/strict";
import test from "node:test";
import type { ComputerUseRuntime } from "@lcode/lcode-cua";
import {
  listTargetWindowsWithRuntime,
  readConfirmedTargetScopeWithRuntime,
} from "./cuaTargetPreview.js";

function createFakeRuntime(
  handler: (call: { toolName: string; arguments: Record<string, unknown> }) => unknown,
) {
  const calls: Array<{ toolName: string; arguments: Record<string, unknown> }> = [];
  let closed = 0;
  let disposed = 0;
  const runtime = {
    async execute(input: { toolName: string; arguments: Record<string, unknown> }) {
      calls.push({ toolName: input.toolName, arguments: input.arguments });
      return handler(input);
    },
    async closeSession() {
      closed += 1;
    },
    async dispose() {
      disposed += 1;
    },
  } as unknown as ComputerUseRuntime;
  return { runtime, calls, stats: () => ({ closed, disposed }) };
}

test("listTargetWindowsWithRuntime filters LCode and assistant self windows and preserves focused ordering", async () => {
  const fake = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      windows: [
        { pid: 100, window_id: 1, app_name: "LCode", title: "LCode Main", focused: true },
        { pid: 200, window_id: 2, app_name: "lcode-dive.exe", title: "LCode Dive", focused: false },
        { pid: 300, window_id: 3, app_name: "Notes", title: "Draft", focused: false },
        { pid: 400, window_id: 4, app_name: "Calculator", title: "Calc", focused: true },
      ],
    },
  }));
  const res = await listTargetWindowsWithRuntime(fake.runtime, {
    workspacePath: "/local/ws",
    pointerContextAvailable: true,
    launcherPid: 100,
    assistantPid: 200,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(
      res.windows.map((w) => [w.pid, w.appDisplayName]),
      [
        [400, "Calculator"],
        [300, "Notes"],
      ],
    );
    assert.equal(res.pointerContextAvailable, true);
  }
  assert.deepEqual(fake.stats(), { closed: 1, disposed: 1 });
});

test("readConfirmedTargetScopeWithRuntime pointer mode returns only role/name/description and refuses password fields without fallback", async () => {
  const safeFake = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      app: { pid: 400, name: "Notes" },
      window: { window_id: 4, title: "Meeting" },
      pointer: { role: "button", name: "Publish", description: "Publishes note" },
    },
  }));
  const okRes = await readConfirmedTargetScopeWithRuntime(safeFake.runtime, {
    workspacePath: "/local/ws",
    pid: 400,
    windowId: 4,
    scope: "pointer",
  });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.scope, "pointer");
    assert.match(okRes.contextText, /role=button/u);
    assert.match(okRes.contextText, /Publish/u);
  }
  assert.equal(safeFake.calls.length, 1);
  assert.equal(safeFake.calls[0]?.arguments.pointer_only, true);
  assert.equal(safeFake.calls[0]?.arguments.include_screenshot, false);

  const pwdFake = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      app: { pid: 400, name: "Browser" },
      window: { window_id: 4, title: "Login" },
      pointer: { role: "password_field", name: "SecretPassword123", description: null },
    },
  }));
  const pwdRes = await readConfirmedTargetScopeWithRuntime(pwdFake.runtime, {
    workspacePath: "/local/ws",
    pid: 400,
    windowId: 4,
    scope: "pointer",
  });
  assert.deepEqual(pwdRes, { ok: false, reason: "protected_field" });
  assert.equal(pwdFake.calls.length, 1, "must never fall back to full-screen capture");
});

test("readConfirmedTargetScopeWithRuntime windowSummary blocks focused password fields, strips sensitive rows, and rejects changed windows", async () => {
  const focusedPwd = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      app: { pid: 500, name: "Vault" },
      window: { window_id: 9, title: "Unlock" },
      elements: [
        { role: "secure_text_field", name: "Master Password", value: "top-secret", focused: true },
        { role: "button", name: "Unlock", visible: true },
      ],
    },
  }));
  const blocked = await readConfirmedTargetScopeWithRuntime(focusedPwd.runtime, {
    workspacePath: "/local/ws",
    pid: 500,
    windowId: 9,
    scope: "windowSummary",
  });
  assert.deepEqual(blocked, { ok: false, reason: "protected_field" });
  assert.equal(focusedPwd.calls.length, 1);

  const mixed = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      app: { pid: 500, name: "Form" },
      window: { window_id: 9, title: "Profile" },
      elements: [
        { role: "password", name: "API Token", value: "sk-secret", visible: true, focused: false },
        { role: "text_field", name: "Remark", value: "raw-input", visible: true, focused: true },
        { role: "button", name: "Save", visible: true, focused: false },
      ],
    },
  }));
  const filtered = await readConfirmedTargetScopeWithRuntime(mixed.runtime, {
    workspacePath: "/local/ws",
    pid: 500,
    windowId: 9,
    scope: "windowSummary",
  });
  assert.equal(filtered.ok, true);
  if (filtered.ok) {
    assert.ok(!filtered.contextText.includes("sk-secret"));
    assert.ok(!filtered.contextText.includes("API Token"));
    assert.ok(!filtered.contextText.includes("raw-input"));
    assert.ok(filtered.contextText.includes("[button] Save"));
  }

  const changedWin = createFakeRuntime(() => ({
    isError: false,
    structuredContent: {
      app: { pid: 500, name: "Form" },
      window: { window_id: 99, title: "Other Window" },
      elements: [],
    },
  }));
  const mismatch = await readConfirmedTargetScopeWithRuntime(changedWin.runtime, {
    workspacePath: "/local/ws",
    pid: 500,
    windowId: 9,
    scope: "windowSummary",
  });
  assert.deepEqual(mismatch, { ok: false, reason: "window_changed" });
});
