import assert from "node:assert/strict";
import test from "node:test";
import { fixture, ref } from "./computer-use-guard-fixture.mjs";

async function setup({ change, write, target = ref } = {}) {
  const harness = await fixture({
    write,
    async read(state, n, sent) {
      state.tree_complete = true;
      Object.assign(state.app, { active: false, name: "Notes" });
      Object.assign(state.window, { focused: false, onscreen: true, title: "Document" });
      Object.assign(state.elements[1], { enabled: true, parent_index: 0, actions: ["press"] });
      Object.assign(state.elements[2], {
        name: "Search",
        enabled: true,
        visible: true,
        editable: true,
        focused: false,
        value: "",
        parent_index: 0,
        actions: ["set_value"],
      });
      state.elements.push({
        index: 4,
        role: "scroll_area",
        stable_id: "list",
        parent_index: 0,
        visible: true,
        enabled: true,
        actions: ["scroll_down"],
      });
      await change?.(state, n, sent);
    },
  });
  const app = await harness.sdk.getApp(target);
  return { ...harness, app };
}

test("background actions pin the original window and only issue native element operations", async () => {
  const { app, writes, calls } = await setup();
  const text = "  first\nsecond ";
  const expected = [
    ["left_click", 1, { mouse_button: "left", click_count: 1 }, () => app.background.click(1)],
    ["type", 2, { text }, () => app.background.typeText(2, text)],
    ["set_value", 2, { value: "" }, () => app.background.setValue(2, "")],
    [
      "scroll",
      4,
      { scroll_direction: "down", scroll_amount: 1 },
      () => app.background.scroll(4, "down"),
    ],
  ];
  for (const [method, index, args, act] of expected) {
    const state = await app.getState();
    state.elements[1].enabled = false;
    await act();
    assert.deepEqual(writes.at(-1), [
      method,
      { target: { type: "element", index }, app_ref: ref, strategy: "a11y", ...args },
    ]);
    await assert.rejects(act, { code: "STALE_STATE" });
  }
  assert.equal(writes.length, 4);
  assert.ok(calls.every(([, args]) => !args.include_screenshot));
});

test("background operations refuse implicit, stale or screenshot-only observations and coordinates", async () => {
  for (const target of [
    { pid: ref.pid },
    "Notes",
    { pid: ref.pid + 1, window_id: ref.window_id },
  ]) {
    const { app, writes } = await setup({ target });
    await app.getState();
    await assert.rejects(app.background.click(1));
    assert.deepEqual(writes, []);
  }
  const { app, writes } = await setup();
  await assert.rejects(app.background.click(1));
  await app.getState();
  await assert.rejects(app.background.click([1, 1]));
  await assert.rejects(app.background.scroll(4, "up"));
  await assert.rejects(app.background.typeText(2, ""));
  await assert.rejects(app.background.setValue(1, "new"));
  await app.getScreenshot();
  await assert.rejects(app.background.click(1));
  assert.deepEqual(writes, []);
});

test("background writes reject stale identity, unsupported, protected or changed fields before dispatch", async () => {
  for (const change of [
    (s) => s.app.pid++,
    (s) => s.window.window_id++,
    (s) => (s.window.window_id_fallback = true),
    (s) => (s.window.onscreen = false),
    (s) => (s.tree_complete = false),
    (s) => (s.tree_truncated = true),
    (s) => (s.app.active = true),
    (s) => (s.window.title = "Another"),
    (s) => (s.elements[2].editable = false),
    (s) => (s.elements[2].enabled = false),
    (s) => (s.elements[2].sensitive = true),
    (s) => (s.elements[2].visible = false),
    (s) => (s.elements[2].actions = []),
    (s) => (s.elements[2].value = "user edit"),
    (s) => (s.elements[2].stable_id = "another"),
    (s) => s.elements.push({ ...s.elements[2], index: 5 }),
    (s) => s.elements.push({ index: 5, role: "dialog", visible: true }),
  ]) {
    const { app, writes } = await setup({ change: (s, n) => n === 3 && change(s) });
    await app.getState();
    await assert.rejects(app.background.setValue(2, "new"), String(change));
    assert.deepEqual(writes, [], String(change));
  }
  for (const patch of [
    { value: null },
    { sensitive: true },
    { role: "AXSecureTextField" },
    { enabled: false },
    { editable: false },
  ]) {
    const { app, writes } = await setup({ change: (s) => Object.assign(s.elements[2], patch) });
    await app.getState();
    await assert.rejects(app.background.setValue(2, "new"));
    assert.deepEqual(writes, []);
  }
});

test("background press never borrows a mouse or falls through the native tab path", async () => {
  for (const change of [
    (s) => (s.elements[1].actions = []),
    (s) => (s.elements[1].sensitive = true),
    (s) => {
      s.app.name = "Chrome";
      s.elements[1].name = "关闭";
      s.elements[0].role = "tab";
    },
  ]) {
    const { app, writes } = await setup({ change });
    await app.getState();
    await assert.rejects(app.background.click(1));
    assert.deepEqual(writes, []);
  }
});

test("stop and concurrent input share the same guard during background preflight", async () => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const { app, sdk, writes } = await setup({
    change: async (_s, n) => {
      if (n === 3) {
        started.resolve();
        await resume.promise;
      }
    },
  });
  await app.getState();
  const inFlight = app.background.click(1);
  await started.promise;
  await assert.rejects(app.click(1), { code: "CONTROLLER_BUSY" });
  await sdk.stop();
  resume.resolve();
  await assert.rejects(inFlight, { code: "CONTROL_STOPPED" });
  assert.deepEqual(writes, []);
});

test("unsupported and uncertain semantic receipts never replay as foreground input", async () => {
  for (const write of [
    () => ({ content: [] }),
    () => ({
      isError: true,
      structuredContent: { code: "action_unavailable", action_sent: false },
    }),
    () => ({ structuredContent: { dispatch_status: "possibly_sent" } }),
    () => {
      throw new Error("closed");
    },
  ]) {
    const { app, writes } = await setup({ write });
    await app.getState();
    await assert.rejects(app.background.click(1));
    await assert.rejects(app.background.click(1));
    assert.equal(writes.length, 1);
  }
});
