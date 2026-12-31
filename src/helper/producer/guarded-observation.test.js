import test from "node:test";
import assert from "node:assert/strict";
import { createXa11yProducer } from "./xa11y-producer.js";
import { createHelperBackend } from "../helper-backend.js";

const app_ref = { pid: 621, window_id: 17 };
const context = { workspaceKey: "fixture", sessionId: "test" };
const pointerQuery = {
  app_ref,
  pointer_only: true,
  include_screenshot: false,
  tree_shown_to_model: false,
};
const point = { ...app_ref, x: 20, y: 20 };
function node(role, props = {}) {
  return {
    role,
    pid: app_ref.pid,
    name: role,
    visible: true,
    enabled: true,
    stableId: role,
    raw: {},
    bounds: { x: 0, y: 0, width: 90, height: 60 },
    nodes: [],
    async children() {
      return this.nodes;
    },
    ...props,
  };
}

function fixture(t, platform = "win32", options = {}) {
  const actions = [];
  const button = node("button", {
    actions: ["press"],
    name: "Apply",
    description: "Apply the changes",
    press: async () => actions.push("press"),
  });
  const root = node("window", { active: true, raw: { window_id: 17 }, nodes: [button] });
  const windows = [root];
  const app = { pid: 621, name: "Fixture", isForeground: true, windows: async () => windows };
  const f = { actions, root, button, app, windows, readPointer: () => point, onInit() {} };
  const producer = createXa11yProducer({
    ...options,
    platform,
    paste: async () => actions.push("paste"),
    readPointer: (ref) => f.readPointer(ref),
    loadXa11y: async () => ({
      App: { list: async () => [app] },
      inputSim: () => {
        f.onInit();
        return {
          moveTo: async () => {
            actions.push("move");
            f.onMove?.();
          },
          mouseDown: async () => actions.push("down"),
          mouseUp: async () => actions.push("up"),
          click: async () => actions.push("click"),
          typeText: async () => actions.push("type"),
          press: async () => {
            actions.push("key");
            f.onPress?.();
          },
        };
      },
      screenshot: async () => {
        actions.push("screenshot");
        return {
          width: 100,
          height: 80,
          toPng: () => Buffer.from("test"),
          mappingAvailable: true,
          imageToDesktop: (x, y) => [x, y],
        };
      },
    }),
    launcher: { launch: async () => actions.push("launch") },
  });
  f.producer = producer;
  f.run = (method, args = {}) => producer.dispatch(method, { app_ref, ...args }, context);
  f.observe = (opts = {}) => f.run("get_app_state", opts);
  f.ask = (opts = {}) => f.observe({ ...pointerQuery, ...opts });
  t.after(() => producer.dispose());
  return f;
}

test("smooth drag without modifiers rechecks the drop target before mouse down", async (t) => {
  const f = fixture(t, "win32", { motionProfile: "smooth" });
  f.button.bounds = { x: 0, y: 0, width: 30, height: 40 };
  const drop = node("button", { stableId: "drop", bounds: { x: 40, y: 0, width: 40, height: 40 } });
  f.root.nodes.push(drop);
  await f.observe({ include_screenshot: true });
  f.onMove = () => {
    drop.stableId = "replacement";
  };
  await assert.rejects(f.run("left_click_drag", { from_target: [10, 10], to: [55, 15] }), {
    code: "STALE_STATE",
    actionSent: true,
  });
  assert.deepEqual(f.actions, ["screenshot", "move"]);
});

for (const platform of ["win32", "darwin", "linux"]) {
  test(
    platform + " pointer observation only exposes the hit label and never establishes authority",
    async (t) => {
      const f = fixture(t, platform);
      let valuesRead = 0;
      Object.defineProperty(f.button, "value", {
        get() {
          valuesRead++;
          return "private";
        },
      });
      const backend = createHelperBackend({
        capability: "fixture",
        generation: 2,
        producer: f.producer,
      });
      t.after(() => backend.dispose());
      const result = await backend.execute({
        method: "get_app_state",
        input: pointerQuery,
        context,
      });
      assert.deepEqual(result.result.structuredContent, {
        app: { pid: 621 },
        window: { window_id: 17 },
        pointer: { role: "button", name: "Apply", description: "Apply the changes" },
      });
      assert.equal(valuesRead, 0);
      await assert.rejects(f.run("left_click", { target: 1 }), { code: "ELEMENT_UNAVAILABLE" });
      assert.deepEqual(f.actions, []);
      const shown = await f.observe();
      await f.ask();
      const repeated = await f.observe();
      assert.equal(repeated.base_state_id, shown.state_id);
      assert.equal(repeated.tree_complete, true);
    },
  );
}

test("pointer rejects screenshot, unpinned, query coordinates and app launch attempts", async (t) => {
  const f = fixture(t);
  for (const params of [
    { include_screenshot: true },
    { tree_shown_to_model: true },
    { app_ref: { name: "unknown" } },
    { app_ref: { pid: 621 } },
    { target: [20, 20] },
    { pointer_only: "yes" },
  ]) {
    await assert.rejects(f.ask(params), { code: "INVALID_REQUEST" });
  }
  assert.deepEqual(f.actions, []);
});

for (const [reason, mutate] of Object.entries({
  "password parent": (f) => {
    f.root.raw = { window_id: 17, ax_subrole: "AXSecureTextField" };
  },
  "protected child": (f) => {
    f.button.nodes.push(node("text", { raw: { uia_is_password: true } }));
  },
  "unknown protection": (f) => {
    Object.defineProperty(f.button, "raw", {
      get() {
        throw Error("private");
      },
    });
  },
  "unreadable child geometry": (f) => {
    f.button.nodes.push(node("text", { raw: { is_password: true }, bounds: null }));
  },
  editable: (f) => {
    f.button.editable = true;
  },
  ambiguous: (f) => f.root.nodes.push(node("link")),
  incomplete: (f) => {
    f.button.children = async () => {
      throw Error("private");
    };
  },
  "foreground lost": (f) => {
    f.root.active = false;
  },
  "different window": (f) => {
    f.readPointer = () => ({ ...point, window_id: 21 });
  },
  "different process": (f) => {
    f.readPointer = () => ({ ...point, pid: 333 });
  },
  "moved while reading": (f) => {
    let x = 20;
    f.readPointer = () => ({ ...point, x: x++ });
  },
  outside: (f) => {
    f.readPointer = () => ({ ...point, y: 130 });
  },
  "backend unavailable": (f) => {
    f.readPointer = () => {
      throw Error("private");
    };
  },
  excluded: (f) => {
    f.app.name = "1Password";
  },
  helper: (f) => {
    f.app.name = "LCode Dive";
  },
})) {
  test("pointer rejects " + reason, async (t) => {
    const f = fixture(t);
    mutate(f);
    await assert.rejects(
      f.ask(),
      (e) => e.code !== "INVALID_REQUEST" && !e.actionSent && !e.message.includes("private"),
    );
    assert.deepEqual(f.actions, []);
  });
}

test("tree completeness and secure fields are explicit", async (t) => {
  const f = fixture(t);
  f.button.raw = { isPassword: true };
  f.button.value = "never exported";
  const state = await f.observe();
  assert.equal(state.elements[1].sensitive, true);
  assert.equal(JSON.stringify(state).includes("never exported"), false);
  f.root.nodes = [];
  assert.equal((await f.observe()).tree_complete, false);
  f.root.children = async () => {
    throw Error("partial");
  };
  assert.equal((await f.observe({ include_screenshot: true })).tree_complete, false);
});

for (const role of [
  "dialog",
  "menu",
  "popover",
  "alert_dialog",
  "AXDialog",
  "AXMenu",
  "alert-dialog",
  "popup menu",
  "AXSheet",
]) {
  test("unexpected " + role + " survives a silent rebind and blocks stale input", async (t) => {
    const f = fixture(t);
    await f.observe();
    f.root.nodes.push(node(role));
    await f.observe({ tree_shown_to_model: false });
    await assert.rejects(f.run("left_click", { target: 1 }), { actionSent: false });
    assert.deepEqual(f.actions, []);
    await f.observe();
    await f.run("left_click", { target: 1 });
    assert.deepEqual(f.actions, ["press"]);
  });
}

test("native subroles count as modal but ordinary menu items do not", async (t) => {
  const f = fixture(t);
  await f.observe();
  f.root.nodes.push(node("menu_item"));
  await f.run("left_click", { target: 1 });
  f.root.nodes.push(node("group", { raw: { ax_subrole: "AXSystemDialog" } }));
  await assert.rejects(f.run("left_click", { target: 1 }), { actionSent: false });
  assert.deepEqual(f.actions, ["press"]);
});

test("foreground sibling dialog blocks underlying semantic press", async (t) => {
  const f = fixture(t);
  await f.observe();
  f.windows.push(node("dialog", { active: true, raw: { window_id: 88 } }));
  await assert.rejects(f.run("left_click", { target: 1 }), { actionSent: false });
  assert.deepEqual(f.actions, []);
});

test("fresh semantic target is necessary even if an old handle remains callable", async (t) => {
  const f = fixture(t);
  await f.observe();
  f.root.nodes = [node("button", { name: "Delete", actions: ["press"] })];
  await assert.rejects(f.run("left_click", { target: 1 }), { actionSent: false });
  assert.deepEqual(f.actions, []);
});

test("modal appearing after simulator initialization blocks raster click", async (t) => {
  const f = fixture(t);
  await f.observe({ include_screenshot: true });
  f.actions.length = 0;
  f.onInit = () => f.root.nodes.push(node("dialog"));
  await assert.rejects(f.run("left_click", { target: [20, 20] }), { actionSent: false });
  assert.deepEqual(f.actions, []);
});

test("coordinates cannot silently change to a different action at the same spot", async (t) => {
  const f = fixture(t);
  await f.observe({ include_screenshot: true });
  f.button.name = "Remove";
  await f.observe({ tree_shown_to_model: false });
  await assert.rejects(f.run("left_click", { target: [20, 20] }), { actionSent: false });
  assert.deepEqual(f.actions, ["screenshot"]);
});

test("the browser document is only a container for the pointed button", async (t) => {
  const f = fixture(t);
  f.root.nodes = [node("web_area", { nodes: [node("document", { nodes: [f.button] })] })];
  assert.equal((await f.ask()).pointer.name, "Apply");
  f.root.nodes[0].nodes[0].nodes = [];
  await assert.rejects(f.ask(), { code: "ELEMENT_UNAVAILABLE" });
});

test("keyboard focus changes before an implicit paste cannot redirect text", async (t) => {
  const f = fixture(t);
  f.button.focused = true;
  await f.observe();
  f.button.focused = false;
  f.root.nodes.push(node("text_field", { focused: true, editable: true }));
  await assert.rejects(f.run("paste", { text: "private" }), {
    code: "FOREGROUND_REQUIRED",
    actionSent: false,
  });
  assert.deepEqual(f.actions, []);
});

test("a new keyboard focus after initialization cannot take implicit text", async (t) => {
  const f = fixture(t);
  f.button.focused = true;
  await f.observe();
  f.onInit = () => {
    f.button.focused = false;
    f.root.nodes.push(node("text_field", { focused: true, editable: true }));
  };
  await assert.rejects(f.run("type", { text: "private", strategy: "event" }), {
    actionSent: false,
  });
  assert.deepEqual(f.actions, []);
});

test("the focused button cannot be repurposed during input initialization", async (t) => {
  for (const change of [
    { name: "Delete" },
    { visible: false },
    { enabled: false },
    { editable: true },
  ]) {
    const f = fixture(t);
    f.button.focused = true;
    await f.observe();
    f.onInit = () => Object.assign(f.button, change);
    await assert.rejects(f.run("key", { text: "Enter" }), {
      code: "FOREGROUND_REQUIRED",
      actionSent: false,
    });
    assert.deepEqual(f.actions, []);
  }
});

test("menu between repeats preserves the first dispatch only", async (t) => {
  const f = fixture(t);
  await f.observe();
  f.onPress = () => f.root.nodes.push(node("menu"));
  await assert.rejects(f.run("key", { text: "a", repeat: 2 }), { actionSent: true });
  assert.deepEqual(f.actions, ["key"]);
});

test("exclude helper processes without excluding LCode isolated diagnostic windows", async (t) => {
  const f = fixture(t);
  f.app.name = "LCode Dive.exe";
  await assert.rejects(f.run("key", { text: "a" }), { actionSent: false });
  f.app.name = "LCode";
  await f.run("key", { text: "a" });
  assert.deepEqual(f.actions, ["key"]);
});

for (const platform of ["win32", "darwin", "linux"]) {
  test(
    platform + " validates background controls at the last semantic dispatch boundary",
    async (t) => {
      const f = fixture(t, platform);
      f.app.isForeground = false;
      f.root.active = false;
      const input = node("text_field", {
        actions: ["set_value"],
        value: "draft",
        editable: true,
        setValue: async () => f.actions.push("replace"),
        typeText: async () => f.actions.push("insert"),
      });
      const list = node("scroll_area", {
        actions: ["scroll_down"],
        performAction: async () => f.actions.push("scroll"),
      });
      f.root.nodes.push(input, list);
      const replace = () => f.run("set_value", { strategy: "a11y", target: 2, value: "new" });
      const insert = () => f.run("type", { strategy: "a11y", target: 2, text: "add" });
      const press = () => f.run("left_click", { strategy: "a11y", target: 1 });
      const scroll = () =>
        f.run("scroll", {
          strategy: "a11y",
          target: 3,
          scroll_direction: "down",
          scroll_amount: 1,
        });
      for (const act of [press, replace, insert, scroll]) {
        await f.observe();
        await act();
      }
      assert.deepEqual(f.actions, ["press", "replace", "insert", "scroll"]);
      f.actions.length = 0;
      for (const [element, patch, act] of [
        [input, { value: "edited" }, replace],
        [input, { value: "edited" }, insert],
        [input, { editable: false }, replace],
        [input, { editable: false }, insert],
        [input, { actions: [] }, replace],
        [input, { enabled: false }, insert],
        [f.button, { actions: [] }, press],
        [list, { actions: [] }, scroll],
        [f.root, { active: true }, press],
        [f.root, { visible: false }, press],
      ]) {
        const orig = { ...element };
        await f.observe();
        await f.observe({ tree_shown_to_model: false });
        Object.assign(element, patch);
        await assert.rejects(act(), { actionSent: false });
        Object.assign(element, orig);
      }
      await f.observe();
      input.value = "changed before silent read";
      await f.observe({ tree_shown_to_model: false });
      await assert.rejects(replace(), { actionSent: false });
      input.value = null;
      await f.observe();
      await assert.rejects(replace(), { actionSent: false });
      input.raw = { protected: true };
      await f.observe();
      await assert.rejects(insert(), { actionSent: false });
      await assert.rejects(
        f.producer.dispatch(
          "left_click",
          { app_ref, strategy: "a11y", target: 1 },
          { ...context, requireForeground: true },
        ),
        { code: "FOREGROUND_REQUIRED", actionSent: false },
      );
      assert.deepEqual(f.actions, []);
    },
  );
}

for (const platform of ["win32", "darwin", "linux"]) {
  test(
    platform + " 后台无 ID 只有在具名控件唯一且三次完整观察一致时才允许原生语义调用",
    async (t) => {
      const f = fixture(t, platform);
      f.app.isForeground = f.root.active = false;
      f.button.stableId = null;
      f.root.children = async () => f.root.nodes.map((n) => ({ ...n }));
      const press = (strategy = "a11y") => f.run("left_click", { target: 1, strategy });
      const observe = async () => {
        await f.observe();
        await f.observe({ tree_shown_to_model: false });
      };
      await observe();
      await press();
      assert.deepEqual(f.actions.splice(0), ["press"]);
      for (const strategy of ["auto", "event"]) {
        await observe();
        await assert.rejects(press(strategy), { actionSent: false });
      }
      const old = { ...f.button };
      for (const patch of [
        { name: " " },
        { pid: 11 },
        { bounds: null },
        { visible: false },
        { enabled: false },
      ]) {
        Object.assign(f.button, patch);
        await observe();
        await assert.rejects(press(), { actionSent: false });
        Object.assign(f.button, old);
      }
      for (const extra of [{ ...f.button }, node("dialog")]) {
        f.root.nodes.push(extra);
        await observe();
        await assert.rejects(press(), { actionSent: false });
        f.root.nodes.pop();
      }
      const other = node("static_text");
      f.root.nodes.push(other);
      for (const pre of [true, false]) {
        await f.observe();
        if (pre) other.name = "changed";
        await f.observe({ tree_shown_to_model: false });
        if (!pre) other.name = "changed";
        await assert.rejects(press(), { actionSent: false });
        other.name = "original";
      }
      f.root.active = true;
      await observe();
      await assert.rejects(press(), { actionSent: false });
      assert.deepEqual(f.actions, []);
    },
  );
}
