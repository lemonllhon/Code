import assert from "node:assert/strict";
import test from "node:test";
import { app_ref, context, fixture, node } from "./browser-tab-fixture.js";

const behind = { ...context, requireForeground: false };
function chromeToolbar({ children }) {
  const slots = Array.from({ length: 48 }, (_, i) =>
    node(i % 2 ? "button" : "group", null, {
      nodes: [
        node("alert", null, {
          enabled: i % 2 === 0,
          actions: [],
          raw: { class_name: "AXVirtualView", control_type_id: 50020 },
        }),
      ],
    }),
  );
  const toolbar = node("toolbar", null, { nodes: slots });
  children.push(toolbar);
  return { toolbar, parent: slots[0], alert: slots[0].nodes[0] };
}

for (const background of [true, false]) {
  test(
    "empty native Chrome toolbar live regions allow a single " +
      (background ? "background press" : "foreground click"),
    async (t) => {
      const f = fixture(t, { background, mutate: chromeToolbar });
      const { elements } = await f.observe();
      assert.equal(elements.filter((row) => row.visible && row.popup).length, 48);
      await f.observe(false);
      const result = background ? await f.click({ strategy: "a11y" }, behind) : await f.click();
      assert.equal(result.action_sent, true);
      assert.deepEqual(f.sent, background ? [["press", "One", 3]] : [["click", 3]]);
    },
  );
}

test("empty alert exemption is limited to unambiguous, inert native toolbar leaves", async (t) => {
  for (const mutate of [
    ({ alert }) => {
      alert.raw = {};
    },
    ({ alert }) => {
      alert.raw.class_name = "Different";
    },
    ({ alert }) => {
      alert.name = "Save changes?";
    },
    ({ alert }) => {
      alert.value = "Save changes?";
    },
    ({ alert }) => {
      alert.description = "Save changes?";
    },
    ({ alert }) => {
      alert.raw.modal = true;
    },
    ({ alert }) => {
      alert.raw.subrole = "dialog";
    },
    ({ alert }) => {
      alert.sensitive = true;
    },
    ({ alert }) => {
      alert.nodes = [node("text", null)];
    },
    ({ alert }) => {
      alert.bounds = { x: 20, y: 45, width: 18, height: 22 };
    },
    ({ alert }) => {
      alert.actions.push("press");
    },
    ({ alert }) => {
      alert.focusable = true;
    },
    ({ alert }) => {
      alert.active = true;
    },
    ({ alert }) => {
      alert.stableId = "id";
    },
    ({ alert }) => {
      alert.role = "alertdialog";
    },
    ({ toolbar }) => {
      toolbar.role = "group";
    },
    ({ parent }) => {
      parent.role = "menu_item";
    },
    ({ toolbar, children }) => {
      children.pop();
      children[2].nodes.push(toolbar);
    },
  ]) {
    for (const phase of [1, 2, 3]) {
      const f = fixture(t, {
        background: true,
        mutate(args) {
          const slots = chromeToolbar(args);
          if (args.seq === phase) mutate({ ...args, ...slots });
        },
      });
      await f.observe();
      await f.observe(false);
      await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
      assert.deepEqual(f.sent, []);
    }
  }
});

test("background tab action requires an explicit PID and window, a11y and single unmodified press", async (t) => {
  const opts = { strategy: "a11y" };
  for (const [settings, overrides, ctx = behind] of [
    [{}, {}, context],
    [{}, { strategy: "event" }],
    [{}, { strategy: "auto" }],
    [{}, { target: 16 }],
    [{}, { click_count: 2 }],
    [{}, { modifiers: ["ctrl"] }],
    [{}, { app_ref: { pid: app_ref.pid } }],
    [{}, { app_ref: { name: "Chrome", window_id: app_ref.window_id } }],
    [{ platform: "darwin" }, {}],
    [{ platform: "linux" }, {}],
    [{ browser: "Notes" }, {}],
  ]) {
    const f = fixture(t, { background: true, ...settings });
    await f.observe();
    await f.observe(false);
    await assert.rejects(f.click({ ...opts, ...overrides }, ctx), (e) => !e.actionSent);
    assert.deepEqual(f.sent, []);
  }
});
test("background tab action revalidates focus, identity, sibling dialogs, selection and cancellation", async (t) => {
  for (const mutate of [
    ({ root }) => {
      root.active = true;
    },
    ({ app }) => {
      app.isForeground = true;
    },
    ({ root }) => {
      root.name = "Different";
    },
    ({ root }) => {
      root.visible = false;
    },
    ({ root }) => {
      root.bounds.width--;
    },
    ({ tabs }) => {
      tabs[0].raw.pinned = true;
    },
    ({ tabs }) => {
      tabs[0].name = tabs[1].name;
    },
    ({ tabs }) => {
      tabs[2].selected = false;
      tabs[0].selected = true;
    },
    ({ tabs }) => {
      tabs[0].nodes[1].actions = [];
    },
    ({ tabs }) => {
      tabs[0].nodes[1].bounds.x++;
    },
    ({ children }) => {
      children.push(node("dialog", null));
    },
    ({ root, app }) => {
      app.windows = async () => [root, node("dialog", null, { active: true })];
    },
    ({ root, app }) => {
      app.windows = async () => [root, node("dialog", null, { active: false })];
    },
    ({ root, app }) => {
      app.windows = async () => [root, node("window", null, { raw: { modal: true } })];
    },
    ({ abort }) => abort.abort(),
  ]) {
    for (const phase of [2, 3]) {
      const f = fixture(t, {
        background: true,
        mutate(args) {
          if (args.seq === phase) mutate(args);
        },
      });
      await f.observe();
      await f.observe(false);
      await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
      assert.deepEqual(f.sent, []);
    }
  }
});

test("only Windows complete browser observations advertise guarded background tab press", async (t) => {
  for (const [settings, expected] of [
    [{}, true],
    [{ background: true }, true],
    [{ browser: "Editor" }, undefined],
    [{ platform: "darwin" }, undefined],
    [{ platform: "linux" }, undefined],
    [
      {
        mutate({ tabs }) {
          tabs[0].visible = undefined;
        },
      },
      undefined,
    ],
  ]) {
    const f = fixture(t, settings);
    for (const shown of [true, false])
      assert.equal((await f.observe(shown)).native_tab_background_press, expected);
  }
});

function addRenderer({ children }) {
  const wrong = { x: 80, y: 0, width: 2470, height: 1240 };
  const link = node("button", wrong, { actions: ["press"] });
  const web = node("web_area", wrong, {
    stableId: "RootWebArea",
    raw: { automation_id: "RootWebArea" },
    nodes: [link],
  });
  const renderer = node(
    "group",
    { ...wrong, y: 130 },
    { raw: { class_name: "Chrome_RenderWidgetHostHWND" }, nodes: [web] },
  );
  children.push(renderer);
  return { renderer, web, link };
}
test("Chrome web content above its native render host is clipped at the host, never the tab bar", async (t) => {
  const f = fixture(t, {
    background: true,
    mutate(args) {
      addRenderer(args);
      addRenderer(args);
      chromeToolbar(args);
    },
  });
  await f.observe();
  await f.observe(false);
  await f.click({ strategy: "a11y" }, behind);
  assert.deepEqual(f.sent, [["press", "One", 3]]);
});
test("ordinary overlaps and native popups cannot be hidden by render host clipping", async (t) => {
  for (const change of [
    ({ root }) => {
      root.raw.class_name = "Other";
    },
    ({ renderer }) => {
      renderer.raw = {};
    },
    ({ renderer }) => {
      renderer.pid++;
    },
    ({ renderer }) => {
      renderer.bounds.y = 40;
    },
    ({ renderer }) => {
      renderer.bounds = null;
    },
    ({ renderer }) => {
      renderer.bounds.y = 800;
    },
    ({ web }) => {
      web.stableId = "Other";
    },
    ({ web }) => {
      web.raw = {};
    },
    ({ link }) => {
      link.role = "alertdialog";
    },
    ({ children, link }) => {
      children.push(link);
    },
  ]) {
    const f = fixture(t, {
      background: true,
      mutate(args) {
        const branch = addRenderer(args);
        if (args.seq === 3) change({ ...branch, ...args });
      },
    });
    await f.observe();
    await f.observe(false);
    await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
    assert.deepEqual(f.sent, []);
  }
});

test("a foreground sibling within the same app cannot authorize background tab press", async (t) => {
  const f = fixture(t, { background: true, appActive: true });
  await f.observe();
  await f.observe(false);
  await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
  assert.deepEqual(f.sent, []);
});

test("only Chromium's selected view_20 may change its verified memory suffix", async (t) => {
  for (const background of [false, true]) {
    const f = fixture(t, {
      background,
      mutate({ tabs, seq }) {
        tabs[2].name += ["", " - 内存用量 - 19.5 MB", "", " - Memory usage - 2,1 GB"][seq];
      },
    });
    const shown = await f.observe();
    assert.equal(shown.elements.find((row) => row.selected).name, "Keep - 内存用量 - 19.5 MB");
    await f.observe(false);
    await f.click({ strategy: "a11y" }, background ? behind : context);
    assert.deepEqual(f.sent, [["press", "One", 3]]);
  }
});
test("memory labels cannot hide target changes, ambiguous tabs or a wrong window", async (t) => {
  for (const change of [
    ({ tabs }) => {
      tabs[0].name += " - 内存用量 - 1 MB";
    },
    ({ tabs }) => {
      tabs[2].name = "Wrong - 内存用量 - 1 MB";
    },
    ({ tabs }) => {
      tabs[2].name += " - Memory usage - 1 MB edited";
    },
    ({ tabs }) => {
      tabs[2].name += " - 内存用量 - 1 MB";
      tabs[0].name = "Keep";
    },
    ({ tabs }) => {
      tabs[2].name += " - 内存用量 - 1 MB";
      tabs[2].stableId = "foreign";
    },
    ({ tabs, root }) => {
      tabs[2].name += " - 内存用量 - 1 MB";
      root.raw.class_name = "Other";
    },
  ]) {
    const f = fixture(t, {
      background: true,
      mutate(args) {
        if (args.seq === 3) change(args);
      },
    });
    await f.observe();
    await f.observe(false);
    await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
    assert.deepEqual(f.sent, []);
  }
});

test("selected memory suffix does not make duplicate native titles unique", async (t) => {
  for (const name of ["Keep", "Keep - 内存用量 - 2 MB"]) {
    const f = fixture(t, {
      background: true,
      mutate({ tabs }) {
        tabs[0].name = name;
        tabs[2].name = "Keep - 内存用量 - 2 MB";
      },
    });
    await f.observe();
    await f.observe(false);
    await assert.rejects(f.click({ strategy: "a11y" }, behind), (e) => !e.actionSent);
    assert.deepEqual(f.sent, []);
  }
});
