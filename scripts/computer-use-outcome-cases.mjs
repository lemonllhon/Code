import assert from "node:assert/strict";
import test from "node:test";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";

const goal = { kind: "appears", role: "status", name: "已保存" };
const field = {
  index: 1,
  stable_id: "field",
  role: "text_field",
  value: "",
  focused: true,
  editable: true,
};
const toggle = { index: 2, stable_id: "check", role: "checkbox", checked: false };
const save = { index: 3, stable_id: "save", role: "button", name: "保存" };
const saved = { index: 4, stable_id: "label", role: "status", visible: true, name: goal.name };
const success = { structuredContent: { action_sent: true }, content: [] };
const envelope = (body, isError = false) => ({
  isError,
  content: [{ type: "text", text: JSON.stringify(body) }],
});

async function fixture({ read, write, platform = process.platform } = {}) {
  const appRef = { pid: 42, window_id: 77 };
  const calls = [],
    emitted = [],
    structured = [];
  let updates = 0;
  const globals = {
    process: { platform },
    nodeRepl: {
      write: (text) => emitted.push(text),
      emitStructuredResult: (data) => structured.push(data),
    },
    [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
      async call(method, args) {
        calls.push({ method, args });
        if (method === "stop_computer_control") return success;
        if (method !== "get_app_state") {
          updates++;
          return write ? write(method, args) : success;
        }
        const state = {
          state_id: "s" + calls.length,
          text: "do not project hidden text",
          app: { pid: 42 },
          window: { window_id: 77 },
          elements: [
            { index: 0, role: "window", stable_id: "win" },
            { ...field },
            { ...toggle },
            { ...save },
          ],
        };
        const err = await read?.(state, updates, calls.length);
        return (
          err ?? {
            structuredContent: state,
            content: [{ type: "text", text: JSON.stringify(state) }],
          }
        );
      },
    },
  };
  const sdk = await setupComputerUseRuntime({ globals });
  const app = await sdk.getApp(appRef);
  await app.elements();
  structured.length = 0;
  return { app, sdk, calls, emitted, structured, writes: () => updates };
}

test("verify performs one pinned click and confirms only a newly visible, exact status", async () => {
  let polls = 0;
  const f = await fixture({
    read(state, writes) {
      if (writes) state.elements.push(++polls === 1 ? { ...saved, visible: false } : saved);
    },
  });
  const out = await f.app.click(3, { verify: goal });
  assert.equal(out.status, "confirmed");
  assert.equal(out.dispatch, "sent");
  assert.equal(out.reason, "appeared");
  assert.equal(out.observations, 3);
  assert.equal(f.writes(), 1);
  assert.deepEqual(f.structured, []);
  assert.deepEqual(f.emitted, [JSON.stringify(out)]);
  assert.doesNotMatch(f.emitted[0], /已保存|hidden text/);
  for (const { method, args } of f.calls.slice(2)) {
    assert.deepEqual(args.app_ref, { pid: 42, window_id: 77 });
    if (method === "get_app_state") {
      assert.equal(args.include_screenshot, false);
      assert.equal(args.tree_shown_to_model, false);
    } else {
      assert.equal(method, "left_click");
      assert.equal(args.return_state, undefined);
      assert.equal(args.verify, undefined);
    }
  }
});

test("new status cannot be inferred from stale or ambiguous visibility", async () => {
  const legacy = await fixture({
    read(state) {
      state.elements.push(saved);
    },
  });
  const skipped = await legacy.app.click(3, { verify: goal });
  assert.equal(skipped.status, "not_executed");
  assert.equal(skipped.reason, "already_visible");
  assert.equal(legacy.writes(), 0);
  const ambiguous = await fixture({
    read(state, writes) {
      if (writes) state.elements.push(saved, { ...saved, index: 5 });
    },
  });
  assert.equal((await ambiguous.app.click(3, { verify: goal })).status, "unconfirmed");
  assert.equal(ambiguous.writes(), 1);
});

test("checked guards duplicate toggle requests and skips an already-satisfied goal", async () => {
  const f = await fixture({
    read(state, writes) {
      state.elements[2].checked = !!writes;
    },
  });
  const opts = { verify: { kind: "checked", equals: true } };
  const first = f.app.click(2, opts);
  assert.equal((await f.app.click(2, opts)).reason, "busy");
  assert.equal((await first).status, "confirmed");
  assert.equal((await f.app.click(2, opts)).reason, "already_satisfied");
  assert.equal(f.writes(), 1);
});

test("multi-line value is compared only on the same control, plain-text evidence stays private", async () => {
  const text = "内容\n第二行";
  for (const method of ["setValue", "typeText", "paste"]) {
    const f = await fixture({
      read(state, writes) {
        if (writes) state.elements[1].value = text;
      },
    });
    const opts = { verify: { kind: "value", index: 1, equals: text } };
    const out =
      method === "setValue"
        ? await f.app.setValue(1, text, { verify: { kind: "value" } })
        : await f.app[method](text, opts);
    assert.equal(out.status, "confirmed");
    assert.equal(out.reason, "value_matched");
    assert.equal(f.writes(), 1);
    assert.ok(!f.emitted[0].includes("第二行"));
    assert.deepEqual(f.structured, []);
  }
});

test("refuses secret, unreadable, unfocused and unidentifiable fields before raw input", async () => {
  for (const patch of [
    { role: "secure_text_field" },
    { role: "password" },
    { value: null },
    { focused: false },
    { stable_id: null },
  ]) {
    const f = await fixture({
      read(state) {
        Object.assign(state.elements[1], patch);
      },
    });
    const out = await f.app.typeText("x", { verify: { kind: "value", index: 1, equals: "x" } });
    assert.equal(out.status, "not_executed");
    assert.equal(f.writes(), 0);
  }
});

test("do not accept another window, replaced field or a partial tree as evidence", async () => {
  for (const replace of [
    (state) => state.window.window_id++,
    (state) => state.app.pid++,
    (state) => (state.elements[1].stable_id = "other"),
    (state) => state.elements.push({ ...state.elements[1], index: 5 }),
    (state) => (state.tree_unavailable_reason = "missing"),
  ]) {
    const f = await fixture({
      read(state, writes) {
        if (writes) {
          state.elements[1].value = "x";
          replace(state);
        }
      },
    });
    const out = await f.app.setValue(1, "x", { verify: { kind: "value" } });
    assert.equal(out.status, "unconfirmed");
    assert.equal(out.dispatch, "sent");
    assert.equal(out.retryable, false);
    assert.equal(f.writes(), 1);
  }
});

test("malformed goals do not fall through to ordinary actions", async () => {
  const f = await fixture();
  for (const verify of [
    null,
    {},
    false,
    { ...goal, timeoutMs: 6000 },
    { ...goal, name: "" },
    { ...goal, screen: true },
    { kind: "checked", equals: "false" },
  ]) {
    const out = await f.app.click(3, { verify });
    assert.equal(out.status, "not_executed");
  }
  assert.equal(f.writes(), 0);
  assert.equal(await f.app.click(3), undefined);
  assert.equal(f.writes(), 1);
});

test("unknown delivery, possibly_sent and not_ready never retry or leak the broker message", async () => {
  for (const write of [
    () => {
      throw new Error("private");
    },
    () => envelope({ dispatch_status: "possibly_sent", message: "private", retryable: true }),
    () => envelope({ action_sent: true, code: "timeout", message: "private" }, true),
    () => envelope({ kind: "CUA_NOT_READY", retryable: true, message: "private" }),
  ]) {
    const f = await fixture({ write });
    const out = await f.app.click(3, { verify: goal });
    assert.notEqual(out.status, "confirmed");
    assert.equal(out.retryable, false);
    assert.equal(f.writes(), 1);
    assert.doesNotMatch(f.emitted.join(""), /private/);
    assert.deepEqual(f.structured, []);
  }
});

test("read permission denied after sending remains unconfirmed", async () => {
  const f = await fixture({
    read(_state, writes) {
      if (writes)
        return {
          isError: true,
          structuredContent: {
            code: "access_denied",
            action_sent: false,
            dispatch_status: "not_sent",
          },
          content: [],
        };
    },
  });
  const out = await f.app.click(3, { verify: goal });
  assert.equal(out.dispatch, "sent");
  assert.equal(out.status, "unconfirmed");
  assert.equal(f.writes(), 1);
});

test("read deadline discards late evidence and never repeats the save", async () => {
  const late = Promise.withResolvers();
  const f = await fixture({
    async read(state, writes) {
      if (writes) {
        await late.promise;
        state.elements.push(saved);
      }
    },
  });
  const out = await f.app.click(3, { verify: { ...goal, timeoutMs: 80 } });
  assert.equal(out.status, "unconfirmed");
  assert.equal(out.reason, "timeout");
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.writes(), 1);
  assert.deepEqual(f.emitted, [JSON.stringify(out)]);
  assert.equal((await f.app.click(3, { verify: goal })).reason, "observe_first");
  await assert.rejects(f.app.click(3), { actionSent: true, code: "STALE_STATE" });
  assert.equal(f.writes(), 1);
});

test("a changed window reference cannot override an explicit binding", async () => {
  const f = await fixture({
    read(state, _writes, index) {
      if (index !== 1) state.window.window_id = 99;
    },
  });
  const out = await f.app.click(3, { verify: goal });
  assert.equal(out.status, "not_executed");
  assert.equal(f.writes(), 0);
});

for (const method of ["typeText", "paste"]) {
  const verify = { kind: "value", index: 1, equals: "x" };
  test(method + " accepts a focused UIA container and pins the actual field", async () => {
    const f = await fixture({
      read(state, writes) {
        state.elements[0].focused = true;
        state.elements[1].parent_index = 0;
        if (writes) state.elements[1].value = "x";
      },
    });
    const out = await f.app[method]("x", { verify });
    assert.equal(out.status, "confirmed");
    const write = f.calls.find((row) => row.method !== "get_app_state");
    assert.deepEqual(write.args.target, { type: "element", index: 1 });
    assert.equal(f.writes(), 1);
  });
  test(
    method + " rejects conflicting editable focus before dispatch and during readback",
    async () => {
      for (const after of [false, true]) {
        const f = await fixture({
          read(state, writes) {
            if (!!writes === after) state.elements.push({ ...field, index: 4, stable_id: "other" });
            if (writes) state.elements[1].value = "x";
          },
        });
        const out = await f.app[method]("x", { verify });
        assert.equal(out.reason, "focus_changed");
        assert.equal(out.status, after ? "unconfirmed" : "not_executed");
        assert.equal(f.writes(), after ? 1 : 0);
      }
    },
  );
}

test("permission rejection is distinguished from unknown delivery", async () => {
  const f = await fixture({
    write() {
      return envelope(
        { code: "permission_denied", action_sent: false, dispatch_status: "not_sent" },
        true,
      );
    },
  });
  const out = await f.app.click(3, { verify: goal });
  assert.equal(out.status, "not_executed");
  assert.equal(out.reason, "permission_denied");
});

test("possibly sent outranks a conflicting startup retry hint on ordinary actions", async () => {
  const f = await fixture({
    write() {
      return envelope({
        kind: "CUA_NOT_READY",
        retryable: true,
        action_sent: true,
        dispatch_status: "possibly_sent",
      });
    },
  });
  await assert.rejects(f.app.click(3), { actionSent: true });
  assert.equal(f.writes(), 1);
});

test("stop cancels a cold-start retry without blocking an explicit new request", async () => {
  const entered = Promise.withResolvers();
  let cold = true;
  const f = await fixture({
    write() {
      if (!cold) return success;
      entered.resolve();
      cold = false;
      return envelope({ kind: "CUA_NOT_READY", retryable: true });
    },
  });
  const pending = f.app.click(3);
  await entered.promise;
  await f.sdk.stop();
  await assert.rejects(pending, { actionSent: false, code: "CONTROL_STOPPED" });
  assert.equal(f.writes(), 1);
  await f.app.click(3);
  assert.equal(f.writes(), 2);
});

test("stop during preflight prevents dispatch, stop during readback retains dispatch", async () => {
  for (const after of [false, true]) {
    const ready = Promise.withResolvers(),
      pause = Promise.withResolvers();
    const f = await fixture({
      async read(state, writes, seq) {
        if (seq > 2 && !!writes === after) {
          ready.resolve();
          await pause.promise;
          state.elements.push(saved);
        }
      },
    });
    const request = f.app.click(3, { verify: goal });
    await ready.promise;
    await f.sdk.stop("manual");
    const out = await request;
    pause.resolve();
    assert.equal(out.reason, "cancelled");
    assert.equal(out.dispatch, after ? "sent" : "not_sent");
    assert.equal(f.writes(), after ? 1 : 0);
  }
});
