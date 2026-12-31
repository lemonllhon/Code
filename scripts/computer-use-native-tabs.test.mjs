import assert from "node:assert/strict";
import test from "node:test";
import { fixture, ref } from "./computer-use-guard-fixture.mjs";

async function browser(mode = "ok") {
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
      state.elements = rows;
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
  const app = await sdk.getApp(ref);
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
