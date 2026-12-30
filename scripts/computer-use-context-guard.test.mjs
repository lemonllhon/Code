import assert from "node:assert/strict";
import test from "node:test";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";

const ref = { pid: 412, window_id: 29 };
const pointer = { role: "button", name: "设置", description: null };
const menu = { role: "AXMenu", visible: true, stable_id: "menu1", index: 3 };
const goal = { verify: { kind: "appears", role: "status", name: "saved" } };

async function fixture({ read, write, describe } = {}) {
  let seq = 0;
  const writes = [],
    calls = [],
    output = [],
    media = [];
  const globals = {
    nodeRepl: {
      write: (text) => output.push(text),
      emitStructuredResult: (msg) => media.push(msg),
    },
    [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
      async call(method, args) {
        calls.push([method, args]);
        if (method === "stop_computer_control") return { content: [] };
        if (method !== "get_app_state") {
          writes.push([method, args]);
          return write?.(args) ?? { content: [], structuredContent: { action_sent: true } };
        }
        if (args.pointer_only) {
          const body = { app: { pid: ref.pid }, window: { window_id: ref.window_id }, pointer };
          return describe?.(body) ?? { structuredContent: body, content: [] };
        }
        const state = {
          state_id: "s" + ++seq,
          app: { pid: ref.pid },
          window: { window_id: ref.window_id, bounds: [0, 0, 100, 200], focused: true },
          text: "private",
          elements: [
            { index: 0, role: "window", stable_id: "win" },
            { index: 1, role: "button", stable_id: "send", name: "发送", visible: true },
            { index: 2, role: "text_field", stable_id: "field", focused: true, editable: true },
          ],
        };
        await read?.(state, seq, writes.length);
        return {
          structuredContent: state,
          content: args.include_screenshot
            ? [{ type: "image", mimeType: "image/png", data: "aW1hZ2U=" }]
            : [],
        };
      },
    },
  };
  const sdk = await setupComputerUseRuntime({ globals });
  return { sdk, calls, writes, output, media };
}

test("a read-only pointer query does not bind, capture, emit the original state, or authorize input", async () => {
  const f = await fixture();
  assert.deepEqual(await f.sdk.describePointer(ref), pointer);
  assert.deepEqual(f.calls, [
    [
      "get_app_state",
      { app_ref: ref, pointer_only: true, include_screenshot: false, tree_shown_to_model: false },
    ],
  ]);
  assert.deepEqual(f.media, []);
  assert.deepEqual(f.output, []);
  for (const target of [undefined, "Example", { pid: 123 }, { ...ref, window_id: -1 }]) {
    await assert.rejects(f.sdk.describePointer(target));
  }
  assert.equal(f.calls.length, 1);
});

test("unexpected pointer response must not project media or a full tree", async () => {
  const f = await fixture({
    describe: (body) => ({
      structuredContent: { ...body, elements: [{ value: "private" }] },
      content: [{ type: "image", data: "x" }],
    }),
  });
  await assert.rejects(f.sdk.describePointer(ref));
  assert.deepEqual(f.media, []);
  assert.deepEqual(f.output, []);
  assert.equal(f.calls.length, 1);
});

for (const [reason, mutate] of [
  ["unexpected_overlay", (s) => s.elements.push(menu)],
  ["unexpected_overlay", (s) => s.elements.push({ ...menu, role: "alert_dialog" })],
  ["target_changed", (s) => (s.elements[1].stable_id = "other")],
  ["target_changed", (s) => (s.elements[1].name = "删除")],
  ["window_changed", (s) => s.window.window_id++],
  ["focus_changed", (s) => (s.window.focused = false)],
]) {
  test(
    "ordinary and verified writes stop before dispatch on " + reason + " " + mutate,
    async () => {
      for (const verified of [false, true]) {
        const f = await fixture({
          read(s, n) {
            if (n >= 2) mutate(s);
          },
        });
        const app = await f.sdk.getApp({ pid: ref.pid });
        if (verified) {
          const result = await app.click(1, goal);
          assert.equal(result.reason, reason);
          assert.equal(result.dispatch, "not_sent");
        } else await assert.rejects(app.click(1), { code: "STALE_STATE", actionSent: false });
        assert.equal(f.writes.length, 0);
        assert.equal(f.calls[1][1].include_screenshot, false);
        assert.equal(f.calls[1][1].tree_shown_to_model, false);
      }
    },
  );
}

test("a known open menu may be targeted after re-observation, and hidden menus do not block input", async () => {
  const f = await fixture({
    read(s, n) {
      if (n > 1) s.elements.push({ ...menu, visible: n > 2 });
    },
  });
  const app = await f.sdk.getApp({ pid: ref.pid });
  await app.click(1);
  assert.deepEqual(f.writes[0][1].app_ref, ref);
  await assert.rejects(app.click(1), { code: "STALE_STATE" });
  await app.elements();
  await app.click(1);
  assert.equal(f.writes.length, 2);
});

test("unrequested modal after dispatch invalidates coincident proof", async () => {
  const f = await fixture({
    read(s, n, writes) {
      if (writes) s.elements.push(menu, { ...goal.verify, visible: true });
    },
  });
  const app = await f.sdk.getApp(ref);
  const result = await app.click(1, goal);
  assert.equal(result.status, "unconfirmed");
  assert.equal(result.reason, "unexpected_overlay");
  assert.equal(result.dispatch, "sent");
  assert.equal(f.writes.length, 1);
});

test("unverified typing blocks an unexpected focused field and never sends to it", async () => {
  const f = await fixture({
    read(s, n) {
      if (n > 1) s.elements[2].stable_id = "other";
    },
  });
  const app = await f.sdk.getApp(ref);
  await assert.rejects(app.typeText("private"), { code: "STALE_STATE" });
  assert.equal(f.writes.length, 0);
});

test("stop overtakes the ordinary preflight and prevents a late write", async () => {
  const pause = Promise.withResolvers();
  const f = await fixture({
    read(s, n) {
      if (n === 2) return pause.promise;
    },
  });
  const app = await f.sdk.getApp(ref);
  const first = app.click(1);
  await f.sdk.stop();
  pause.resolve();
  await assert.rejects(first, { code: "CONTROL_STOPPED", actionSent: false });
  assert.equal(f.writes.length, 0);
});

test("uncertain dispatch forces a fresh observation before any further ordinary input", async () => {
  const f = await fixture({
    write: () => ({ structuredContent: { dispatch_status: "possibly_sent" }, content: [] }),
  });
  const app = await f.sdk.getApp(ref);
  await assert.rejects(app.click(1), { actionSent: true });
  await assert.rejects(app.click(1), { code: "STALE_STATE", actionSent: true });
  assert.equal(f.writes.length, 1);
});

test("visual hint compares only opted-in observations with matching window geometry", async () => {
  const f = await fixture({
    read(s, n) {
      if (n === 5) s.window.bounds[2]++;
    },
  });
  const app = await f.sdk.getApp(ref);
  await app.getScreenshot();
  const compare = { compareWithPrevious: true };
  await app.getScreenshot(compare);
  assert.equal(f.output.length, 0);
  await app.getScreenshot(compare);
  assert.deepEqual(JSON.parse(f.output[0]), { type: "lcode_cua_visual_hint", sameBytes: true });
  await app.getScreenshot(compare);
  assert.equal(f.output.length, 1);
  assert.equal(f.calls.filter(([, args]) => args.include_screenshot).length, 4);
  assert.equal(f.writes.length, 0);
});

test("concurrent writes and changed identities cannot pass an unresolved preflight", async () => {
  const pause = Promise.withResolvers();
  const f = await fixture({
    read(s, n) {
      if (n === 2) return pause.promise;
    },
  });
  const app = await f.sdk.getApp(ref);
  const first = app.click(1);
  await assert.rejects(app.click(1), { code: "CONTROLLER_BUSY" });
  await app.elements();
  pause.resolve();
  await assert.rejects(first, { code: "STALE_STATE" });
  assert.equal(f.writes.length, 0);
});

test("duplicate identity and editable focus drift never authorize input", async () => {
  for (const change of ["duplicate", "moved", "protected", "replaced"]) {
    const f = await fixture({
      read(s, n) {
        if (n === 1) return;
        if (change === "duplicate") s.elements.push({ ...s.elements[1], index: 3 });
        if (change === "protected") s.elements[1].sensitive = true;
        if (change === "moved") s.elements[1].parent_index = 3;
        if (change === "replaced") s.elements[2].index = 4;
      },
    });
    const app = await f.sdk.getApp(ref);
    const action = change === "replaced" ? app.typeText("private") : app.click(1);
    await assert.rejects(action, { code: "STALE_STATE" });
    assert.equal(f.writes.length, 0);
  }
});

test("guard rejection requires an explicit observation even if the popup disappears", async () => {
  const f = await fixture({
    read(s, n) {
      if (n === 2) s.elements.push(menu);
    },
  });
  const app = await f.sdk.getApp(ref);
  const before = await app.click(1, goal);
  assert.equal(before.reason, "unexpected_overlay");
  await assert.rejects(app.click(1), { actionSent: false, code: "STALE_STATE" });
  assert.equal(f.writes.length, 0);
  await app.elements();
  await app.click(1);
  assert.equal(f.writes.length, 1);
});

test("failed dispatch with no transport receipt cannot be retried as if it never started", async () => {
  const f = await fixture({
    write() {
      throw new Error("disconnected");
    },
  });
  const app = await f.sdk.getApp(ref);
  await assert.rejects(app.click(1), { actionSent: true, dispatchStatus: "possibly_sent" });
  await assert.rejects(app.click(1), { code: "STALE_STATE", actionSent: true });
  assert.equal(f.writes.length, 1);
});

test("new focus, system sheets or window popup flags invalidate the last observation", async () => {
  for (const popup of [
    null,
    { role: "window", popup: true },
    { role: "AXSystemDialog" },
    { role: "modal_panel" },
  ]) {
    const f = await fixture({
      read(s, n) {
        if (!popup) s.elements[2].focused = n !== 1;
        else if (n > 1) s.elements.push({ ...menu, ...popup });
      },
    });
    const app = await f.sdk.getApp(ref);
    await assert.rejects(app.typeText("private"), { code: "STALE_STATE", actionSent: false });
    assert.equal(f.writes.length, 0);
  }
});

test("Enter follows the focused button, never its container or an ambiguous sibling", async () => {
  for (const mode of ["moved", "ambiguous", "same", "none"]) {
    const f = await fixture({
      read(s, n) {
        s.elements = [
          { index: 0, depth: 0, role: "window", focused: true },
          { index: 1, parent_index: 0, role: "group", focused: n === 1 && mode !== "none" },
          {
            index: 2,
            parent_index: 1,
            role: "button",
            name: "确定",
            focused: mode !== "none" && (mode !== "moved" || n === 1),
          },
          {
            index: 3,
            parent_index: 1,
            role: "button",
            name: "删除",
            focused: mode === "ambiguous" || (mode === "moved" && n > 1),
          },
        ];
      },
    });
    const app = await f.sdk.getApp(ref);
    if (mode === "same" || mode === "none") {
      await app.pressKey("Enter");
      assert.equal(f.writes.length, 1);
    } else {
      await assert.rejects(app.pressKey("Enter"), { code: "STALE_STATE", actionSent: false });
      assert.equal(f.writes.length, 0);
    }
  }
});

test("a cold-start retry must repeat the preflight if the target changed during backoff", async () => {
  const f = await fixture({
    read(s, n) {
      if (n > 2) s.elements.push(menu);
    },
    write: () => ({
      content: [{ type: "text", text: JSON.stringify({ kind: "CUA_NOT_READY", retryable: true }) }],
    }),
  });
  const app = await f.sdk.getApp(ref);
  await assert.rejects(app.click(1), { code: "STALE_STATE", actionSent: false });
  assert.equal(f.writes.length, 1);
});
