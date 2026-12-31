import assert from "node:assert/strict";
import test from "node:test";
import type { ComputerUseRuntime, ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import {
  listTargetWindowsWithRuntime,
  readConfirmedTargetScopeWithRuntime,
} from "./cuaTargetPreview.js";

type RuntimeRead = {
  toolName: string;
  arguments: Record<string, unknown>;
  context: ComputerUseRuntimeContext;
};

function createFakeRuntime(handler: (call: RuntimeRead) => unknown) {
  const calls: Array<{ toolName: string; arguments: Record<string, unknown> }> = [];
  let closed = 0;
  let disposed = 0;
  const runtime = {
    async execute(input: RuntimeRead) {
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

test("listTargetWindowsWithRuntime resolves app_ref before reading windows and checks both focus signals", async () => {
  const fake = createFakeRuntime((call) => {
    if (call.toolName === "list_apps") {
      return {
        structuredContent: [
          { pid: 100, name: "LCode", active: false },
          { pid: 200, name: "lcode-dive.exe", active: false },
          { pid: 300, name: "Notes", active: false },
          { pid: 400, name: "Calculator", active: true },
        ],
      };
    }
    const { pid } = call.arguments.app_ref as { pid: number };
    return {
      structuredContent: [
        {
          window_id: pid / 100,
          title: pid === 400 ? "Calc" : "Draft",
          focused: true,
          onscreen: true,
        },
      ],
    };
  });
  const res = await listTargetWindowsWithRuntime(fake.runtime, {
    workspacePath: "/local/ws",
    pointerContextAvailable: true,
    launcherPid: 100,
    assistantPid: 200,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(
      res.windows.map((w) => [w.pid, w.appDisplayName, w.windowId, w.focused]),
      [
        [400, "Calculator", 4, true],
        [300, "Notes", 3, false],
      ],
    );
    assert.equal(res.pointerContextAvailable, true);
  }
  assert.deepEqual(fake.calls, [
    { toolName: "list_apps", arguments: {} },
    { toolName: "list_windows", arguments: { app_ref: { pid: 400 } } },
    { toolName: "list_windows", arguments: { app_ref: { pid: 300 } } },
  ]);
  assert.deepEqual(fake.stats(), { closed: 1, disposed: 1 });
});

test("target discovery fails closed on invalid or inaccessible lists", async () => {
  for (const result of [{ isError: true }, { structuredContent: {} }]) {
    const fake = createFakeRuntime((call) =>
      call.toolName === "list_apps"
        ? { structuredContent: [{ pid: 400, name: "Notes", active: true }] }
        : result,
    );
    const res = await listTargetWindowsWithRuntime(fake.runtime, {
      workspacePath: "/local/ws",
      pointerContextAvailable: false,
    });
    assert.deepEqual(res, { ok: false, reason: "window-list-failed" });
    assert.deepEqual(fake.stats(), { closed: 1, disposed: 1 });
  }
});

test("automatic voice discovery does not enumerate background apps, hidden or mismatched windows", async () => {
  const fake = createFakeRuntime(({ toolName }) => ({
    content: [
      {
        type: "text",
        text: JSON.stringify(
          toolName === "list_apps"
            ? [
                { pid: 10, name: "LCode", active: false },
                { pid: 11, name: "Editor", active: false },
                { pid: 12, name: "Notes", active: true },
              ]
            : [
                { window_id: 1, focused: true, onscreen: false },
                { pid: 11, window_id: 2, focused: true },
                { window_id: 3, focused: true, title: "Draft" },
              ],
        ),
      },
    ],
  }));
  const res = await listTargetWindowsWithRuntime(fake.runtime, {
    workspacePath: "/local/ws",
    pointerContextAvailable: true,
    foregroundOnly: true,
  });
  assert.deepEqual(fake.calls, [
    { toolName: "list_apps", arguments: {} },
    { toolName: "list_windows", arguments: { app_ref: { pid: 12 } } },
  ]);
  assert.deepEqual(res, {
    ok: true,
    pointerContextAvailable: true,
    windows: [
      { pid: 12, windowId: 3, appDisplayName: "Notes", windowTitle: "Draft", focused: true },
    ],
  });
});

const notes = { pid: 12, name: "Notes", active: true };
const draft = { window_id: 3, focused: false, title: "Draft" };

async function discoverWithSamples(samples: (unknown[] | "error")[], foregroundOnly = true) {
  const contexts = new Set<ComputerUseRuntimeContext>();
  let count = 0;
  const fake = createFakeRuntime(({ context }) => {
    contexts.add(context);
    const sample = samples[count++];
    return sample === "error" ? { isError: true } : { structuredContent: sample };
  });
  const result = await listTargetWindowsWithRuntime(fake.runtime, {
    workspacePath: "/local/ws",
    pointerContextAvailable: false,
    foregroundOnly,
  });
  assert.equal(contexts.size, 1);
  assert.deepEqual(fake.stats(), { closed: 1, disposed: 1 });
  assert.deepEqual(
    fake.calls,
    samples.map((_, i) =>
      i % 2 === 0
        ? { toolName: "list_apps", arguments: {} }
        : { toolName: "list_windows", arguments: { app_ref: { pid: notes.pid } } },
    ),
  );
  return result;
}

test("foreground-only discovery rechecks a transient focus gap once in the original session", async () => {
  for (const first of [[], [draft]]) {
    const focused = { ...draft, focused: true, title: "Ready" };
    const res = await discoverWithSamples([[notes], first, [notes], [focused]]);
    assert.deepEqual(res, {
      ok: true,
      pointerContextAvailable: false,
      windows: [
        { pid: 12, windowId: 3, focused: true, appDisplayName: "Notes", windowTitle: "Ready" },
      ],
    });
  }
  const missing = await discoverWithSamples([[notes], [draft], [notes], [draft]]);
  assert.ok(missing.ok && !missing.windows.some((win) => win.focused));
});

test("foreground discovery rejects conflicting apps, identity drift and read failures without replay", async () => {
  const self = { pid: 13, name: "LCode", active: true };
  for (const samples of [
    [[notes], "error"],
    [[notes], [draft], "error"],
    [[notes], [draft], [notes], "error"],
  ] satisfies (unknown[] | "error")[][]) {
    assert.deepEqual(await discoverWithSamples(samples), {
      ok: false,
      reason: "window-list-failed",
    });
  }
  for (const samples of [[[notes, self]], [[notes], [draft], [notes, self]]]) {
    assert.deepEqual(await discoverWithSamples(samples), {
      ok: false,
      reason: "ambiguous_target_window",
    });
  }
  for (const samples of [
    [[notes], [draft], []],
    [[notes], [draft], [{ ...notes, pid: 14 }]],
    [[notes], [draft], [{ ...notes, name: "Other" }]],
    [[notes], [draft], [{ ...notes, bundle_id: "org.example.other" }]],
    [[notes], [draft], [notes], [{ ...draft, window_id: 4, focused: true }]],
    [[notes], [draft], [notes], [{ ...draft, window_id: 4 }]],
    [[notes], [draft], [notes], []],
  ] satisfies (unknown[] | "error")[][]) {
    assert.deepEqual(await discoverWithSamples(samples), {
      ok: false,
      reason: "window_changed",
    });
  }
});

test("foreground recheck never promotes an ambiguous, synthetic, hidden or untrusted window", async () => {
  const focused = { ...draft, focused: true };
  const other = { ...focused, window_id: 4 };
  for (const samples of [
    [[]],
    [[{ ...notes, name: "LCode" }]],
    [[notes], [{ ...focused, window_id_fallback: true }]],
    [[notes], [focused, other]],
    [[notes], [], [notes], [focused, other]],
    [[notes], [draft], [notes], [{ ...focused, window_id_fallback: true }]],
    [[notes], [draft], [notes], [{ ...focused, onscreen: false }]],
    [[notes], [draft], [notes], [{ ...focused, pid: 14 }]],
  ]) {
    const res = await discoverWithSamples(samples);
    assert.ok(!res.ok || res.windows.filter((win) => win.focused).length !== 1);
  }
  const manual = await discoverWithSamples([[notes], [draft]], false);
  assert.ok(manual.ok && manual.windows.length === 1 && !manual.windows[0]?.focused);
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
