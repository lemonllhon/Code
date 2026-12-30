import assert from "node:assert/strict";
import test from "node:test";
import { createActionVerification } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/action-verification.mjs";
import { guardContext } from "../../../apps/lcode-cli/plugins/lcode-cua-plugin/scripts/context-guard.mjs";

function makeWindowState(stateId, elements, overrides = {}) {
  return {
    state_id: stateId,
    app: { pid: 700, name: "Notes", ...overrides.app },
    window: { window_id: 12, title: "Form", focused: true, ...overrides.window },
    tree_complete: overrides.tree_complete ?? true,
    tree_truncated: overrides.tree_truncated ?? false,
    elements,
  };
}

function makeBinding(stateId, elements) {
  return {
    appRef: { pid: 700, window_id: 12 },
    observedRef: { pid: 700, window_id: 12 },
    stateId,
    windowFocused: true,
    elements,
  };
}

test("P2 shared CUA (A10): disappears and truncated tree settle without retry", async () => {
  const baseWithToast = [
    { index: 0, parent_index: null, role: "window", stable_id: "root", name: "App", visible: true },
    {
      index: 1,
      parent_index: 0,
      role: "button",
      stable_id: "close-toast",
      name: "Dismiss",
      visible: true,
      enabled: true,
    },
    {
      index: 2,
      parent_index: 0,
      role: "statictext",
      stable_id: "upload-toast",
      name: "Uploading...",
      visible: true,
    },
  ];

  let readSeq = 0;
  let writes = 0;
  const disappearsVerifier = createActionVerification({
    read: async () =>
      ++readSeq === 1
        ? makeWindowState("d-pre", baseWithToast)
        : makeWindowState("d-post", baseWithToast.slice(0, 2)),
    write: async () => {
      writes += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const dOut = await disappearsVerifier.verify(
    makeBinding("d-0", baseWithToast),
    "left_click",
    { target: { type: "element", index: 1 }, click_count: 1 },
    { verify: { kind: "disappears", role: "statictext", name: "Uploading...", timeoutMs: 500 } },
  );
  assert.equal(dOut.status, "confirmed");
  assert.equal(dOut.reason, "disappeared");
  assert.equal(writes, 1);

  let truncReads = 0;
  let truncWrites = 0;
  const truncBinding = makeBinding("t-0", baseWithToast);
  const truncVerifier = createActionVerification({
    read: async () =>
      ++truncReads === 1
        ? makeWindowState("t-pre", baseWithToast)
        : makeWindowState("t-post", baseWithToast.slice(0, 2), { tree_truncated: true }),
    write: async () => {
      truncWrites += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const tOut = await truncVerifier.verify(
    truncBinding,
    "left_click",
    { target: { type: "element", index: 1 }, click_count: 1 },
    { verify: { kind: "disappears", role: "statictext", name: "Uploading...", timeoutMs: 500 } },
  );
  assert.equal(tOut.status, "unconfirmed");
  assert.equal(tOut.reason, "unreadable");
  assert.equal(tOut.retryable, false);
  assert.equal(truncWrites, 1);
  assert.equal(truncBinding.needsObservation, true);

  const blockedRetry = await truncVerifier.verify(
    truncBinding,
    "left_click",
    { target: { type: "element", index: 1 }, click_count: 1 },
    { verify: { kind: "disappears", role: "statictext", name: "Uploading...", timeoutMs: 500 } },
  );
  assert.equal(blockedRetry.status, "not_executed");
  assert.equal(blockedRetry.reason, "observe_first");
  assert.equal(truncWrites, 1);
});

test("P2 shared CUA (A10): changed, scrolled (>=2 anchors), sidebar false-change, and uncertain disconnect zero-retry", async () => {
  const valueRows = [
    { index: 0, parent_index: null, role: "window", stable_id: "root", name: "App", visible: true },
    {
      index: 1,
      parent_index: 0,
      role: "button",
      stable_id: "inc",
      name: "Increment",
      visible: true,
      enabled: true,
    },
    {
      index: 2,
      parent_index: 0,
      role: "statictext",
      stable_id: "count",
      name: "Count",
      visible: true,
      value: "1",
    },
  ];
  let cReads = 0;
  let cWrites = 0;
  const changedVerifier = createActionVerification({
    read: async () =>
      ++cReads === 1
        ? makeWindowState("c-pre", valueRows)
        : makeWindowState("c-post", [valueRows[0], valueRows[1], { ...valueRows[2], value: "2" }]),
    write: async () => {
      cWrites += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const cOut = await changedVerifier.verify(
    makeBinding("c-0", valueRows),
    "left_click",
    { target: { type: "element", index: 1 }, click_count: 1 },
    { verify: { kind: "changed", index: 2, timeoutMs: 500 } },
  );
  assert.equal(cOut.status, "confirmed");
  assert.equal(cOut.reason, "value_changed");
  assert.equal(cWrites, 1);

  const listBefore = [
    { index: 0, parent_index: null, role: "window", stable_id: "root", name: "App", visible: true },
    {
      index: 1,
      parent_index: 0,
      role: "list",
      stable_id: "main-list",
      name: "Messages",
      visible: true,
      bounds: [200, 50, 400, 400],
    },
    {
      index: 2,
      parent_index: 1,
      role: "listitem",
      stable_id: "row-a",
      name: "Item A",
      visible: true,
      bounds: [210, 100, 360, 40],
    },
    {
      index: 3,
      parent_index: 1,
      role: "listitem",
      stable_id: "row-b",
      name: "Item B",
      visible: true,
      bounds: [210, 160, 360, 40],
    },
    {
      index: 4,
      parent_index: 0,
      role: "listitem",
      stable_id: "sidebar-1",
      name: "Sidebar 1",
      visible: true,
      bounds: [10, 100, 150, 40],
    },
  ];
  const listAfterMoved = [
    listBefore[0],
    listBefore[1],
    { ...listBefore[2], bounds: [210, 60, 360, 40] },
    { ...listBefore[3], bounds: [210, 120, 360, 40] },
    listBefore[4],
  ];
  let sReads = 0;
  let sWrites = 0;
  const scrollOk = createActionVerification({
    read: async () =>
      ++sReads === 1
        ? makeWindowState("sc-pre", listBefore)
        : makeWindowState("sc-post", listAfterMoved),
    write: async () => {
      sWrites += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const scOut = await scrollOk.verify(
    makeBinding("sc-0", listBefore),
    "scroll",
    { target: { type: "element", index: 1 }, scroll_direction: "down", scroll_amount: 1 },
    { verify: { kind: "scrolled", index: 1, timeoutMs: 500 } },
  );
  assert.equal(scOut.status, "confirmed");
  assert.equal(scOut.reason, "scrolled");
  assert.equal(sWrites, 1);

  const sidebarOnlyMoved = [
    listBefore[0],
    listBefore[1],
    listBefore[2],
    listBefore[3],
    { ...listBefore[4], bounds: [10, 40, 150, 40] },
  ];
  let sbReads = 0;
  let sbWrites = 0;
  const scrollSidebarOnly = createActionVerification({
    read: async () =>
      ++sbReads === 1
        ? makeWindowState("sb-pre", listBefore)
        : makeWindowState(`sb-post-${sbReads}`, sidebarOnlyMoved),
    write: async () => {
      sbWrites += 1;
      return { dispatch: "sent" };
    },
    emit: () => {},
    guard: guardContext,
  });
  const sbOut = await scrollSidebarOnly.verify(
    makeBinding("sb-0", listBefore),
    "scroll",
    { target: { type: "element", index: 1 }, scroll_direction: "down", scroll_amount: 1 },
    { verify: { kind: "scrolled", index: 1, timeoutMs: 120 } },
  );
  assert.equal(sbOut.status, "unconfirmed");
  assert.equal(sbOut.reason, "timeout");
  assert.equal(sbWrites, 1, "sidebar false-change must never trigger auto-scroll retry");

  let uncertWrites = 0;
  const uncertainVerifier = createActionVerification({
    read: async () => makeWindowState("u-pre", valueRows),
    write: async () => {
      uncertWrites += 1;
      throw new Error("socket closed mid-flight");
    },
    emit: () => {},
    guard: guardContext,
  });
  const uOut = await uncertainVerifier.verify(
    makeBinding("u-0", valueRows),
    "left_click",
    { target: { type: "element", index: 1 }, click_count: 1 },
    { verify: { kind: "changed", index: 2, timeoutMs: 300 } },
  );
  assert.equal(uOut.status, "unconfirmed");
  assert.equal(uOut.dispatch, "possibly_sent");
  assert.equal(uOut.reason, "dispatch_uncertain");
  assert.equal(uncertWrites, 1);
});
