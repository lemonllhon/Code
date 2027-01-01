import assert from "node:assert/strict";
import test from "node:test";
import { app_ref, context, fixture, node } from "./browser-tab-fixture.js";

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
