import assert from "node:assert/strict";
import test from "node:test";
import { setupComputerUseRuntime } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/computer-use-client.mjs";
import { createActionVerification } from "../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/action-verification.mjs";

const disappears = { kind: "disappears", role: "status", name: "处理中" };
const changed = { kind: "changed", index: 2 };
const scrolled = { kind: "scrolled", index: 3 };
const ref = { pid: 42, window_id: 77 };

function row(index, role, name, parent_index = 0, bounds = [0, 0, 80, 20]) {
  return {
    index,
    stable_id: "id" + index,
    role,
    name,
    parent_index,
    bounds,
    visible: true,
    enabled: true,
  };
}
function snapshot(seq) {
  return {
    app: { pid: ref.pid, name: "Fixture" },
    window: { window_id: ref.window_id, focused: true },
    text: "private tree",
    state_id: "s" + seq,
    elements: [
      row(0, "window", "test", null, [0, 0, 1000, 1000]),
      row(1, "button", "确认"),
      { ...row(2, "slider", "音量"), value: "private value" },
      row(3, "list", "列表", 0, [50, 50, 500, 500]),
      row(4, "list_item", "第一行", 3, [140, 140, 64, 16]),
      row(5, "list_item", "第二行", 3, [220, 220, 64, 16]),
      row(6, "status", "处理中"),
    ],
  };
}

async function fixture(mutate = () => {}) {
  const writes = [],
    reads = [],
    emitted = [];
  let seq = 0;
  const runtime = await setupComputerUseRuntime({
    globals: {
      process: { platform: process.platform },
      nodeRepl: { write: (text) => emitted.push(text) },
      [Symbol.for("lcode.node-repl.computer-use-bridge")]: {
        async call(method, args) {
          if (method === "stop_computer_control") return { content: [] };
          if (method !== "get_app_state") {
            writes.push({ method, args });
            return { structuredContent: { action_sent: true }, content: [] };
          }
          reads.push(args);
          const state = snapshot(++seq);
          await mutate(state, writes.length, reads.length, seq);
          return { structuredContent: state, content: [] };
        },
      },
    },
  });
  const app = await runtime.getApp(ref);
  await app.elements();
  reads.length = 0;
  emitted.length = 0;
  return { app, reads, writes, emitted, runtime };
}

test("disappears waits for exact removal, not an unrelated successful operation", async () => {
  const f = await fixture((state, writes, n) => {
    if (writes && n > 2) state.elements.pop();
  });
  const result = await f.app.click(1, { verify: disappears });
  assert.equal(result.status, "confirmed");
  assert.equal(result.reason, "disappeared");
  assert.equal(result.observations, 3);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.emitted, [JSON.stringify(result)]);
  assert.doesNotMatch(f.emitted.join(""), /private|处理中/);
  for (const read of f.reads) {
    assert.deepEqual(read.app_ref, ref);
    assert.equal(read.tree_shown_to_model, false);
    assert.equal(read.include_screenshot, false);
  }
});

test("disappears requires a unique visible baseline and rejects ambiguous or incomplete later trees", async () => {
  for (const modify of [
    (s) => s.elements.pop(),
    (s) => (s.elements[6].visible = false),
    (s) => s.elements.push(row(7, "status", "处理中")),
    (s) => (s.tree_complete = false),
    (s) => (s.elements[6].stable_id = null),
  ]) {
    const f = await fixture(modify);
    assert.equal((await f.app.click(1, { verify: disappears })).status, "not_executed");
    assert.equal(f.writes.length, 0);
  }
  for (const modify of [
    (s) => (s.tree_unavailable_reason = "missing"),
    (s) => (s.tree_complete = false),
    (s) => (s.tree_truncated = true),
    (s) => (s.tree_complete = "unknown"),
    (s) => (s.state_id = "s2"),
    (s) => (s.elements[5].parent_index = undefined),
    (s) => s.elements.splice(1),
    (s) => (s.elements[2].index = 7),
    (s) => (s.elements[0].stable_id = "replacement"),
    (s) => s.elements.push(row(6, "status", "已更名")),
    (s) => s.elements.push({ ...row(6, "status", "处理中"), stable_id: "replacement" }),
    (s) => s.window.window_id++,
  ]) {
    const f = await fixture((state, writes) => {
      if (!writes) return;
      state.elements.pop();
      modify(state);
    });
    const out = await f.app.pressKey("Enter", { verify: { ...disappears, timeoutMs: 75 } });
    assert.equal(out.status, "unconfirmed");
    assert.equal(out.retryable, false);
    assert.equal(f.writes.length, 1);
  }
});

test("changed follows a readable value by unique stable identity across index shifts without emitting it", async () => {
  const f = await fixture((s, writes) => {
    if (writes) {
      const slider = s.elements.splice(2, 1)[0];
      s.elements.push({ ...slider, value: "private change" });
      for (const [i, item] of s.elements.entries()) {
        item.index = i;
        if (item.parent_index === 3) item.parent_index = 2;
      }
    }
  });
  const result = await f.app.pressKey("ArrowRight", { verify: changed });
  assert.equal(result.status, "confirmed");
  assert.equal(result.reason, "value_changed");
  assert.equal(f.writes.length, 1);
  assert.doesNotMatch(f.emitted.join(""), /private|音量/);
});

test("changed rejects protected, stale, replaced, missing or unchanged evidence without retry", async () => {
  const stale = await fixture((s, _n, _r, seq) => {
    if (seq > 2) s.elements[2].value = "already changed";
  });
  assert.equal((await stale.app.click(1, { verify: changed })).status, "not_executed");
  assert.equal(stale.writes.length, 0);
  const ambiguous = await fixture((s, _n, _r, seq) => {
    if (seq <= 2) s.elements[5].index = 2;
  });
  assert.equal((await ambiguous.app.click(1, { verify: changed })).status, "not_executed");
  assert.equal(ambiguous.writes.length, 0);
  for (const patch of [
    { role: "secure_input" },
    { stable_id: "id3" },
    { sensitive: true },
    { value: null },
    { visible: false },
  ]) {
    const f = await fixture((s) => Object.assign(s.elements[2], patch));
    assert.equal((await f.app.click(1, { verify: changed })).status, "not_executed");
    assert.equal(f.writes.length, 0);
  }
  for (const patch of [
    { value: "later", sensitive: true },
    { value: "later", stable_id: "new" },
    { value: "later", stable_id: "id3" },
    { value: null },
    {},
  ]) {
    const f = await fixture((s, n) => {
      if (n) Object.assign(s.elements[2], patch);
    });
    const out = await f.app.click(1, { verify: { ...changed, timeoutMs: 70 } });
    assert.equal(out.status, "unconfirmed");
    assert.equal(f.writes.length, 1);
    assert.equal((await f.app.click(1, { verify: changed })).reason, "observe_first");
  }
});

test("changed ignores a sibling with the same original value and rejects failed reads", async () => {
  for (const fail of [false, true]) {
    const f = await fixture((s, writes) => {
      if (writes && fail) throw new Error("private details");
      s.elements.push({
        ...s.elements[2],
        index: 7,
        stable_id: "sibling",
        value: writes ? "new" : "private value",
      });
    });
    const out = await f.app.performSecondaryAction(1, "press", {
      verify: { ...changed, timeoutMs: 80 },
    });
    assert.equal(out.status, "unconfirmed");
    assert.equal(f.writes.length, 1);
    assert.doesNotMatch(f.emitted.join(""), /private/);
  }
});

test("stopping a pending scroll readback discards even a valid late displacement", async () => {
  const read = Promise.withResolvers(),
    late = Promise.withResolvers();
  const f = await fixture(async (s, writes) => {
    if (!writes) return;
    read.resolve();
    await late.promise;
    for (const i of [4, 5]) s.elements[i].bounds[1] -= 30;
  });
  const result = f.app.scroll(3, "down", 1, { verify: scrolled });
  await read.promise;
  await f.runtime.stop("test");
  const out = await result;
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(out.reason, "cancelled");
  assert.equal(out.dispatch, "sent");
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.emitted, [JSON.stringify(out)]);
});

test("scrolled uses direction and two independent in-panel anchors on both axes", async () => {
  for (const [dir, axis, movement] of [
    ["up", 1, 28],
    ["down", 1, -28],
    ["right", 0, -28],
    ["left", 0, 28],
  ]) {
    const f = await fixture((s, writes) => {
      if (writes) for (const i of [4, 5]) s.elements[i].bounds[axis] += movement;
    });
    const out = await f.app.scroll(3, dir, 1, { verify: scrolled });
    assert.equal(out.status, "confirmed");
    assert.equal(out.reason, "scrolled");
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].method, "scroll");
    assert.equal(f.writes[0].args.scroll_direction, dir);
    assert.equal(f.writes[0].args.verify, undefined);
    assert.equal(f.writes[0].args.return_state, undefined);
    assert.doesNotMatch(f.emitted.join(""), /private|列表|第一行/);
  }
});

test("scrolled never accepts an opposite direction, adjacent list, replacement page or stationary content", async () => {
  for (const patch of [
    (rows) => {
      rows[4].bounds[1] += 30;
      rows[5].bounds[1] += 30;
    },
    (rows) => {
      rows[4].bounds[1] -= 30;
    },
    (rows) => {
      rows[4].bounds[1] -= 30;
      rows[5].bounds[1] -= 12;
    },
    (rows) => {
      rows[4].name = "替换";
      rows[5].name = "换页";
    },
    (rows) => {
      rows[3].bounds[1] -= 30;
      rows[4].bounds[1] -= 30;
      rows[5].bounds[1] -= 30;
    },
    (rows) =>
      rows.push(row(7, "list", "旁栏"), row(8, "list_item", "旁边", 7, [100, 100, 100, 30])),
    () => {},
  ]) {
    const f = await fixture((s, writes) => {
      if (writes) patch(s.elements);
    });
    const out = await f.app.scroll(3, "down", 1, { verify: { ...scrolled, timeoutMs: 60 } });
    assert.equal(out.status, "unconfirmed");
    assert.equal(out.retryable, false);
    assert.equal(f.writes.length, 1);
  }
});

test("scrolled refuses nested, duplicate or unrelated anchors and ambiguous/mistyped requests before dispatch", async () => {
  const moved = await fixture((s, _n, _r, seq) => {
    if (seq > 2) s.elements[3].bounds[0] += 10;
  });
  assert.equal((await moved.app.scroll(3, "down", 1, { verify: scrolled })).status, "not_executed");
  assert.equal(moved.writes.length, 0);
  for (const patch of [
    (rows) => (rows[4].parent_index = 0),
    (rows) => (rows[4].name = rows[5].name),
    (rows) => (rows[4].stable_id = rows[5].stable_id),
    (rows) => (rows[4].bounds = [-400, -400, 1, 1]),
    (rows) => {
      rows[4].role = "list";
      rows[5].parent_index = 4;
    },
    (rows) => (rows[3].bounds = null),
    (rows) => (rows[3].visible = false),
  ]) {
    const f = await fixture((s) => patch(s.elements));
    const out = await f.app.scroll(3, "down", 1, { verify: scrolled });
    assert.equal(out.status, "not_executed");
    assert.equal(f.writes.length, 0);
  }
  const f = await fixture();
  for (const verify of [
    disappears,
    changed,
    { ...scrolled, index: 4 },
    { kind: "scrolled" },
    { ...scrolled, other: true },
  ]) {
    assert.equal((await f.app.scroll(3, "down", 1, { verify })).reason, "invalid_condition");
  }
  assert.equal(
    (await f.app.scroll([10, 10], "down", 1, { verify: scrolled })).reason,
    "invalid_condition",
  );
  for (const verify of [
    scrolled,
    { kind: "changed" },
    { ...changed, index: -1 },
    { ...disappears, name: " " },
  ]) {
    assert.equal((await f.app.click(1, { verify })).reason, "invalid_condition");
  }
  assert.equal(f.writes.length, 0);
  assert.equal(await f.app.scroll(3, "down", 1), undefined);
  assert.equal(f.writes.length, 1);
});

test("scrolled uses only rows in the chosen panel and accepts legacy 1.0.9 trees", async () => {
  for (const outside of [true, false]) {
    let seq = 0,
      writes = 0;
    const verifier = createActionVerification({
      read: async () => {
        const state = snapshot(++seq);
        const parent = outside ? 0 : 3;
        for (const index of [4, 5]) {
          const item = state.elements[index];
          item.parent_index = parent;
          item.role = "AXRow";
          if (writes) item.bounds[1] -= 32;
        }
        if (outside)
          state.elements.push(
            row(7, "AXRow", "甲", 3, [100, 130, 30, 20]),
            row(8, "AXRow", "乙", 3, [100, 160, 30, 20]),
          );
        return state;
      },
      write: async () => {
        writes++;
        return { dispatch: "sent" };
      },
      emit: () => {},
    });
    const result = await verifier.verify(
      { observedRef: ref, appRef: ref, elements: snapshot(0).elements },
      "scroll",
      { target: { type: "element", index: 3 }, scroll_amount: 1, scroll_direction: "down" },
      { verify: { ...scrolled, timeoutMs: 90 } },
    );
    assert.equal(result.status, outside ? "unconfirmed" : "confirmed");
    assert.equal(writes, 1);
  }
});

test("verified action guard blocks an unexpected modal before or after only one dispatch", async () => {
  for (const blockBefore of [true, false]) {
    let count = 0,
      writes = 0;
    const verifier = createActionVerification({
      read: async () => snapshot(++count),
      guard: (_binding, _method, _args, _state, initial) =>
        initial === blockBefore ? "unexpected_modal" : undefined,
      write: async () => {
        writes++;
        return { dispatch: "sent" };
      },
      emit: () => {},
    });
    const out = await verifier.verify(
      { observedRef: ref, appRef: ref, elements: snapshot(0).elements },
      "left_click",
      { click_count: 1, target: { type: "element", index: 1 } },
      { verify: { ...changed, timeoutMs: 70 } },
    );
    assert.equal(out.reason, "unexpected_modal");
    assert.equal(out.status, blockBefore ? "not_executed" : "unconfirmed");
    assert.equal(writes, blockBefore ? 0 : 1);
  }
});
