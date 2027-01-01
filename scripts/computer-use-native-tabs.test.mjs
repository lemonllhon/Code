import assert from "node:assert/strict";
import test from "node:test";
import { fixture, ref } from "./computer-use-guard-fixture.mjs";

async function browser(mode = "ok", { background = false, explicit = true, alter } = {}) {
  const keep = "Kept - Google Chrome";
  const tabs = ["Left", "Kept", "Right"];
  let sdk;
  const f = await fixture({
    async read(state, seq, count) {
      state.app.name = mode === "wrong-app" ? "Editor" : "Chrome";
      state.window.title = mode === "title" ? "Other" : keep;
      state.window.focused = mode !== "background";
      state.window.bounds = [-20, -11, 2550, 1450];
      const base = { enabled: true, visible: true, actions: [], sensitive: false };
      const rows = [
        { ...base, role: "window", index: 0, depth: 0, parent_index: null },
        {
          ...base,
          role: mode === "document" ? "web_area" : "group",
          index: 1,
          parent_index: 0,
          depth: 1,
        },
        {
          ...base,
          role: "button",
          name: "关闭",
          index: 2,
          parent_index: 1,
          depth: 2,
          actions: ["press"],
        },
        {
          ...base,
          role: "tab_group",
          index: 325,
          parent_index: 1,
          depth: 2,
          bounds: [114, 0, 1098, 62],
        },
      ];
      for (const [i, name] of tabs.entries()) {
        const x = 114 + 357 * i,
          index = 326 + 3 * i;
        rows.push({
          ...base,
          parent_index: 325,
          depth: 3,
          role: "tab",
          stable_id: "view_20",
          index,
          name: mode === "duplicates" ? "same" : name,
          selected: mode === "missing" ? false : mode === "ambiguous" ? true : name === "Kept",
          pinned: mode === "pinned" && name === "Right",
          bounds: [x, 0, 384, 62],
        });
        rows.push({
          ...base,
          index: index + 2,
          parent_index: index,
          depth: 4,
          role: "button",
          name: "关闭",
          actions: ["focus", "press"],
          bounds: [x + 324, 11, 39, 40],
        });
      }
      if (mode === "menu" || (mode === "late-menu" && count > 0))
        rows.push({ ...base, index: 400, parent_index: 0, role: "dialog" });
      if (mode === "move" && seq === 3) rows.at(-1).bounds[0] += 8;
      if (mode === "replaced" && count > 0) rows[4].name = "replacement";
      state.app.active = state.window.focused = !background && mode !== "background";
      state.window.onscreen = true;
      state.tree_complete = true;
      state.native_tab_background_press = true;
      state.elements = rows;
      alter?.(state, seq, count);
    },
    write(args) {
      const pos = (args.target.index - 328) / 3;
      assert.notEqual(tabs[pos], "Kept");
      if (mode === "refused")
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: "element_unavailable",
                action_sent: false,
                dispatch_status: "not_sent",
                details: { reason: "index_stale" },
              }),
            },
          ],
        };
      if (mode === "lost")
        return { content: [], structuredContent: { dispatch_status: "possibly_sent" } };
      if (mode !== "unchanged") tabs.splice(pos, 1);
      if (mode === "stop") void sdk.stop();
    },
  });
  sdk = f.sdk;
  const app = await sdk.getApp(explicit ? ref : { pid: ref.pid });
  return { ...f, app, keep, tabs };
}
test("only sibling close buttons are clicked, in reverse order, preserving the selected native tab", async () => {
  const f = await browser();
  const result = await f.app.closeOtherTabs(f.keep);
  assert.deepEqual(result, { closed: 2, remaining: 1 });
  assert.deepEqual(f.tabs, ["Kept"]);
  assert.deepEqual(
    f.writes.map(([method, args, options]) => [
      method,
      args.target.index,
      args.strategy,
      options.requireForeground,
    ]),
    [
      ["left_click", 334, "event", true],
      ["left_click", 328, "event", true],
    ],
  );
  assert.deepEqual(await f.app.closeOtherTabs(f.keep), { closed: 0, remaining: 1 });
});
test("ambiguous, pinned, web, changed and background targets are never clicked", async () => {
  for (const mode of [
    "document",
    "background",
    "wrong-app",
    "title",
    "pinned",
    "duplicates",
    "ambiguous",
    "missing",
    "move",
    "menu",
  ]) {
    const f = await browser(mode);
    await assert.rejects(f.app.closeOtherTabs(f.keep), { actionSent: false }, mode);
    assert.equal(f.writes.length, 0, mode);
  }
});
test("no retries after a stop, ambiguous dispatch, dialog, change or unconfirmed close", async () => {
  for (const mode of ["lost", "stop", "unchanged", "late-menu", "replaced"]) {
    const f = await browser(mode);
    await assert.rejects(f.app.closeOtherTabs(f.keep), { actionSent: true }, mode);
    assert.equal(f.writes.length, 1, mode);
    await assert.rejects(f.app.click(2), { actionSent: true });
  }
});

test("the ordinary app.click(index) and advertised press use a uniquely owned sibling tab button", async () => {
  for (const action of ["event", "press"]) {
    const f = await browser();
    await f.app.getState();
    if (action === "event") await f.app.click(328);
    else await f.app.performSecondaryAction(328, "press");
    assert.deepEqual(f.tabs, ["Kept", "Right"]);
    assert.equal(f.writes[0][1].strategy, action === "event" ? "event" : "a11y");
    assert.equal(f.writes[0][2].requireForeground, true);
  }
});
test("single click cannot silently retarget an index from the selected tab or another window", async () => {
  for (const mode of ["ok", "document", "background", "ambiguous", "move"]) {
    const f = await browser(mode);
    await f.app.getState();
    await assert.rejects(f.app.click(mode === "ok" ? 331 : 334), { actionSent: false });
    assert.equal(f.writes.length, 0, mode);
  }
});

test("a Helper refusal retains the cause and stops without retrying the same index", async () => {
  const f = await browser("refused");
  await assert.rejects(f.app.closeOtherTabs(f.keep), {
    code: "ELEMENT_UNAVAILABLE",
    message: /Helper/,
    actionSent: false,
    details: {
      brokerCode: "element_unavailable",
      method: "left_click",
      reason: "index_stale",
      confirmedClosed: 0,
    },
  });
  assert.equal(f.writes.length, 1);
});

function placeholders(state) {
  const base = { visible: true, actions: [], enabled: true };
  state.elements.push(
    { ...base, index: 501, depth: 2, role: "toolbar", parent_index: 1 },
    { ...base, index: 502, depth: 3, role: "group", parent_index: 501 },
    ...Array.from({ length: 48 }, (_, i) => ({
      ...base,
      index: 503 + i,
      parent_index: 502,
      depth: 4,
      role: "alert",
      popup: true,
      name: null,
      title: null,
      value: null,
      description: null,
      stable_id: null,
      bounds: null,
      checked: null,
      expanded: null,
      editable: false,
      focused: false,
      focusable: false,
      selected: false,
      active: false,
    })),
  );
}
test("Chromium toolbar announcement placeholders leave native tab buttons usable", async () => {
  for (const background of [false, true]) {
    const f = await browser("ok", { background, alter: placeholders });
    assert.deepEqual(await f.app.closeOtherTabs(f.keep, { background }), {
      closed: 2,
      remaining: 1,
    });
    assert.deepEqual(f.tabs, ["Kept"]);
    for (const [method, args, options] of f.writes) {
      assert.equal(method, "left_click");
      assert.equal(args.strategy, background ? "a11y" : "event");
      assert.equal(options?.requireForeground === true, !background);
      assert.deepEqual(args.app_ref, ref);
    }
  }
});
test("real or ambiguous overlays always block, including alerts resembling placeholders", async () => {
  for (const change of [
    (row) => (row.name = "notice"),
    (row) => (row.value = "message"),
    (row) => (row.focusable = true),
    (row) => (row.modal = true),
    (row) => (row.bounds = [5, 5, 12, 15]),
    (row) => (row.actions = ["press"]),
    (row) => (row.role = "alert_dialog"),
    (row, rows) =>
      rows.push({ index: 600, parent_index: row.index, role: "static_text", visible: true }),
    (row, rows) => (rows.find((r) => r.index === 501).role = "web_area"),
    (row) => (row.parent_index = 1),
    (row, rows) => (rows.find((r) => r.index === 501).parent_index = 502),
  ]) {
    const f = await browser("ok", {
      alter(state) {
        placeholders(state);
        change(state.elements.at(-1), state.elements);
      },
    });
    await assert.rejects(f.app.closeOtherTabs(f.keep), { actionSent: false });
    assert.equal(f.writes.length, 0);
  }
});
test("background tabs require an explicit identity, a capable Helper and stable background focus", async () => {
  const bg = { background: true };
  const unbound = await browser("ok", { background: true, explicit: false });
  await assert.rejects(unbound.app.closeOtherTabs(unbound.keep, bg), { actionSent: false });
  const foreground = await browser();
  await assert.rejects(foreground.app.closeOtherTabs(foreground.keep, bg), { actionSent: false });
  const old = await browser("ok", {
    background: true,
    alter(s) {
      delete s.native_tab_background_press;
    },
  });
  await assert.rejects(old.app.closeOtherTabs(old.keep, bg), {
    code: "ACTION_UNAVAILABLE",
    actionSent: false,
    message: /Helper/,
  });
  for (const mutate of [
    (s) => (s.window.focused = true),
    (s) => (s.app.active = true),
    (s) => (s.window.onscreen = false),
    (s) => (s.tree_complete = false),
    (s) => (s.window.title = "changed"),
    (s) => delete s.native_tab_background_press,
  ]) {
    const f = await browser("ok", {
      background: true,
      alter(s, seq) {
        if (seq === 3) mutate(s);
      },
    });
    await assert.rejects(f.app.closeOtherTabs(f.keep, bg), { actionSent: false });
    assert.equal(f.writes.length, 0);
  }
  assert.equal(unbound.writes.length + foreground.writes.length + old.writes.length, 0);
});
test("background closes stop on partial progress and report confirmed removals", async () => {
  const f = await browser("ok", {
    background: true,
    alter(s, seq, count) {
      if (count === 1 && seq === 6) s.window.focused = true;
    },
  });
  await assert.rejects(
    f.app.closeOtherTabs(f.keep, { background: true }),
    (e) =>
      e.actionSent === true && e.details.confirmedClosed === 1 && e.details.stage === "preflight",
  );
  assert.equal(f.writes.length, 1);
});

test("Chrome may foreground its window and add a verified memory suffix after a native press", async () => {
  const f = await browser("ok", {
    background: true,
    alter(s, seq, count) {
      if (count) {
        s.app.active = s.window.focused = true;
        s.elements.find((t) => t.selected).name +=
          seq % 2 ? " - Memory usage - 21.2 MB" : " - 内存用量 - 19.7 MB";
      }
    },
  });
  assert.deepEqual(await f.app.closeOtherTabs(f.keep, { background: true }), {
    closed: 2,
    remaining: 1,
  });
  assert.deepEqual(
    f.writes.map(([, args, options]) => [args.strategy, Boolean(options?.requireForeground)]),
    [
      ["a11y", false],
      ["a11y", true],
    ],
  );
});
test("an activation cannot hide a changed keep tab, lost focus, window move or duplicate title", async () => {
  for (const change of [
    (s) => (s.elements.find((t) => t.selected).name = "Fake - 内存用量 - 2 MB"),
    (s) => (s.elements.filter((t) => t.role === "tab")[0].name = "Kept"),
    (s) => (s.window.bounds[0] += 20),
    (s, seq) => {
      if (seq === 5) s.window.focused = s.app.active = false;
    },
    (s) => (s.elements.find((t) => t.selected).name += " - other"),
    (s) => {
      s.elements.find((t) => t.selected).name += " - 内存用量 - 3 MB";
      s.elements.find((t) => t.selected).stable_id = "not-tab";
    },
  ]) {
    const f = await browser("ok", {
      background: true,
      alter(s, seq, count) {
        if (count) {
          s.window.focused = s.app.active = true;
          change(s, seq);
        }
      },
    });
    await assert.rejects(f.app.closeOtherTabs(f.keep, { background: true }), { actionSent: true });
    assert.equal(f.writes.length, 1);
  }
});
test("a confirmed removal may reflow the strip, but a changing layout must never be clicked", async () => {
  for (const stable of [true, false]) {
    const f = await browser("ok", {
      background: true,
      alter(s, seq, count) {
        if (count === 1) {
          const widthChange = stable ? Math.min(seq - 4, 1) : seq - 4;
          s.elements.find((t) => t.role === "tab").bounds[2] += widthChange;
        }
      },
    });
    const run = f.app.closeOtherTabs(f.keep, { background: true });
    if (stable) {
      assert.deepEqual(await run, { closed: 2, remaining: 1 });
      assert.equal(f.writes.length, 2);
    } else {
      await assert.rejects(run, (e) => e.actionSent && e.details.confirmedClosed === 1);
      assert.equal(f.writes.length, 1);
    }
  }
});
test("an intervening selection change or missing observations during reflow stop without retry", async () => {
  for (const change of [
    (s) => (s.elements.find((t) => t.selected).name = "Different"),
    (s) => delete s.tree_complete,
    (s) => delete s.app.active,
    (s) => delete s.window.onscreen,
  ]) {
    const f = await browser("ok", {
      background: true,
      alter(s, seq, count) {
        if (count) {
          s.window.focused = s.app.active = true;
          if (seq === 5) change(s);
        }
      },
    });
    await assert.rejects(f.app.closeOtherTabs(f.keep, { background: true }), { actionSent: true });
    assert.equal(f.writes.length, 1);
  }
});
