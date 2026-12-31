import assert from "node:assert/strict";
import test from "node:test";
import { createXa11yProducer } from "./xa11y-producer.js";

const app_ref = { pid: 410, window_id: 920 };
const context = { workspaceKey: "fixture", sessionId: "tabs", requireForeground: true };
function node(role, bounds, options = {}) {
  return {
    role,
    pid: app_ref.pid,
    bounds,
    visible: true,
    enabled: true,
    nodes: [],
    raw: {},
    async children() {
      return this.nodes;
    },
    ...options,
  };
}

// 每次采树都返回新句柄。Chrome 复用 view_20，且同一窗口中有多个无 ID、名称相同的关闭按钮。
function fixture(t, { platform = "win32", mutate = () => {}, browser = "Chrome" } = {}) {
  let read = 0;
  const sent = [];
  const abort = new AbortController();
  const root = node(
    "window",
    { x: 61, y: -11, width: 2510, height: 1462 },
    {
      active: true,
      name: "Keep - Google Chrome",
      raw: { window_id: app_ref.window_id },
      async children() {
        const seq = ++read;
        const tabs = ["One", "Two", "Keep"].map((name, i) => {
          const x = 114 + 357 * i;
          return node(
            "tab",
            { x, y: 0, width: 384, height: 62 },
            {
              stableId: "view_20",
              name,
              selected: i === 2,
              actions: ["focus", "press", "select"],
              nodes: [
                node("image", null),
                node(
                  "button",
                  { x: x + 324, y: 11, width: 39, height: 40 },
                  {
                    name: "关闭",
                    actions: ["focus", "press"],
                    seq,
                    async press() {
                      sent.push(["press", name, seq]);
                    },
                  },
                ),
              ],
            },
          );
        });
        const strip = node("tab_group", { x: 114, y: 0, width: 1098, height: 62 }, { nodes: tabs });
        let parent = strip;
        for (let n = 0; n < 6; n++) parent = node("group", null, { nodes: [parent] });
        const children = [
          parent,
          node("tab_group", null),
          node("document", null, { name: "Dynamic " + seq }),
        ];
        mutate({ seq, root, tabs, strip, parent, children, app, abort });
        return children;
      },
    },
  );
  const app = { pid: app_ref.pid, name: browser, isForeground: true, windows: async () => [root] };
  const producer = createXa11yProducer({
    platform,
    loadXa11y: async () => ({
      App: { list: async () => [app] },
      inputSim: async () => ({ click: async (target) => sent.push(["click", target.seq]) }),
    }),
  });
  t.after(() => producer.dispose());
  return {
    sent,
    stop: () => producer.dispatch("stop_computer_control", {}, context),
    observe: (shown = true) =>
      producer.dispatch("get_app_state", { app_ref, tree_shown_to_model: shown }, context),
    click: (options = {}, ctx = context) =>
      producer.dispatch("left_click", { app_ref, strategy: "event", target: 10, ...options }, ctx, {
        signal: abort.signal,
      }),
  };
}

for (const strategy of ["a11y", "event"]) {
  test(
    strategy +
      " accepts a renewed tab close handle after silent preflight on an unchanged browser strip",
    async (t) => {
      const f = fixture(t);
      const { elements } = await f.observe();
      assert.equal(elements[10].name, "关闭");
      assert.equal(elements[10].stable_id, null);
      await f.observe(false);
      const result = await f.click({ strategy });
      assert.equal(result.action_sent, true);
      assert.deepEqual(f.sent, strategy === "event" ? [["click", 3]] : [["press", "One", 3]]);
    },
  );
}

test("a renewed handle during dispatch works with a directly shown tree too", async (t) => {
  const f = fixture(t, { browser: "msedge.exe" });
  await f.observe();
  await f.click();
  assert.deepEqual(f.sent, [["click", 2]]);
});

for (const [reason, mutate] of Object.entries({
  "browser process identity change": ({ app }) => {
    app.name = "msedge.exe";
  },
  "overlapping control": ({ children, tabs }) => {
    children.push(node("button", tabs[0].nodes[1].bounds, { name: "Other", actions: ["press"] }));
  },
  "tab bar under web content": ({ children, tabs }) => {
    children[2].bounds = tabs[0].bounds;
  },
  "pinned via raw metadata": ({ tabs }) => {
    tabs[0].raw = { is_pinned: true };
  },
  "web content": ({ parent }) => {
    parent.role = "document";
  },
  "foreign process": ({ tabs }) => {
    tabs[0].pid = 999;
  },
  "extra strip": ({ children, strip }) => {
    children.push(strip);
  },
  "no selected tab": ({ tabs }) => {
    tabs[2].selected = false;
  },
  "new selected tab": ({ tabs }) => {
    tabs[2].selected = false;
    tabs[1].selected = true;
  },
  "ambiguous selection": ({ tabs }) => {
    tabs[1].selected = true;
  },
  "duplicate names": ({ tabs }) => {
    tabs[0].name = tabs[1].name;
  },
  "changed title": ({ tabs }) => {
    tabs[1].name = "Different";
  },
  "hidden tab": ({ tabs }) => {
    tabs[0].visible = false;
  },
  "disabled close action": ({ tabs }) => {
    tabs[0].nodes[1].enabled = false;
  },
  "ambiguous close control": ({ tabs }) => {
    tabs[0].nodes.push(tabs[0].nodes[1]);
  },
  pinned: ({ tabs }) => {
    tabs[0].raw = { pinned: true };
  },
  "moved button": ({ tabs }) => {
    tabs[0].nodes[1].bounds.x += 1;
  },
  "moved parent": ({ strip }) => {
    strip.bounds.y += 1;
  },
  modal: ({ children }) => {
    children.push(node("dialog", null));
  },
  "foreground change": ({ app }) => {
    app.isForeground = false;
  },
  cancel: ({ abort }) => abort.abort(),
})) {
  test("renewed tab guards reject " + reason + " before input", async (t) => {
    for (const step of [2, 3]) {
      const f = fixture(t, {
        mutate: (args) => {
          if (args.seq === step) mutate(args);
        },
      });
      await f.observe();
      await f.observe(false);
      await assert.rejects(f.click(), (e) => !e.actionSent);
      assert.deepEqual(f.sent, []);
    }
  });
}

test("ordinary lookalike controls and selected tabs receive no additional dispatch authority", async (t) => {
  for (const [settings, opts, ctx] of [
    [{ browser: "Notes" }, {}],
    [{ platform: "darwin" }, {}],
    [{}, { target: 16 }],
    [{}, { strategy: "auto" }],
    [{}, { app_ref: { pid: app_ref.pid } }],
    [{}, {}, { ...context, requireForeground: false }],
    [
      {
        mutate: ({ parent }) => {
          parent.role = "web_area";
        },
      },
      {},
    ],
    [
      {
        mutate: ({ tabs }) => {
          tabs[0].description = "已固定";
        },
      },
      {},
    ],
    [
      {
        mutate: ({ tabs }) => {
          tabs[0].nodes[1].bounds.x = 471;
        },
      },
      {},
    ],
  ]) {
    const f = fixture(t, settings);
    await f.observe();
    await f.observe(false);
    await assert.rejects(f.click(opts, ctx), (e) => !e.actionSent);
    assert.deepEqual(f.sent, []);
  }
});

test("tab close requires a shown baseline in the active session and does not recover a stopped one", async (t) => {
  const f = fixture(t);
  await f.observe(false);
  await assert.rejects(f.click(), { code: "ELEMENT_UNAVAILABLE" });
  await f.observe();
  await assert.rejects(f.click({}, { ...context, sessionId: "other" }), {
    code: "ELEMENT_UNAVAILABLE",
  });
  await f.stop();
  await assert.rejects(f.click(), { code: "ELEMENT_UNAVAILABLE" });
  assert.deepEqual(f.sent, []);
});
