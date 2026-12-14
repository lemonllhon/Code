import assert from "node:assert/strict";
import test from "node:test";
import { buildRemoteWorkspaceIdentity, projectCombinationId } from "@lcode/shared";
import { createTabStore } from "../store/tabStore.js";
import { lspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import {
  resolveLspActivationTabId,
  watchLspWorkspaceActivation,
} from "./useLspWorkspaceActivation.js";

const source = { isDesktop: true, isSettingsTabActive: false, workspaceShellPath: "/repo" };

test("combination activation uses enabled members only, without crossing devices", () => {
  const store = createTabStore(null);
  const id = store.getState().addTab("/repo", { localProjectId: projectCombinationId("pair") });
  const tab = store.getState().tabs[0];
  assert.ok(tab?.kind === "workspace");
  assert.deepEqual(lspProjectMembers(tab), []);
  const base = { id: "a", label: "", description: "", role: "", path: "/repo", enabled: true };
  const members = lspProjectMembers(tab, {
    id: projectCombinationId("pair"),
    primaryFolderPath: "/repo",
    name: "Pair",
    sourceFolderPaths: ["/repo", "/sdk"],
    members: [
      base,
      { ...base, id: "b", path: "/sdk" },
      { ...base, id: "c", path: "/off", enabled: false },
      {
        ...base,
        id: "d",
        source: {
          kind: "remote",
          deviceId: "device",
          workspaceIdentity: buildRemoteWorkspaceIdentity("/repo", {
            kind: "wsl",
            distro: "Fixture",
          }),
        },
      },
    ],
  });
  assert.deepEqual(
    members.map((m) => [m.workspacePath, m.remote]),
    [
      ["/repo", false],
      ["/sdk", false],
      ["/repo", true],
    ],
  );
  const calls: string[] = [];
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  watchLspWorkspaceActivation(
    store,
    id,
    "/repo",
    () => ({
      notifyLspWorkspaceActivated: async ({ workspacePath }) => {
        calls.push(workspacePath);
      },
    }),
    doc,
    new EventTarget(),
    ["/repo", "/sdk"],
  )();
  assert.deepEqual(calls, ["/repo", "/sdk"]);
});

test("only the restored foreground project qualifies, including switches sharing a path", () => {
  const store = createTabStore(null);
  const current = () => resolveLspActivationTabId(store.getState(), source);
  assert.equal(current(), null);
  store.getState().restoreTabs(["/background", "/repo"], 1);
  const project = store.getState().activeTabId;
  assert.ok(project);
  assert.equal(current(), project);
  store.getState().ensureWorkspaceTab("/prewarm");
  assert.equal(current(), project);
  store.getState().openSettingsTab();
  assert.equal(current(), null);
  store.getState().returnFromSettings();
  const combination = store
    .getState()
    .addTab("/repo", { localProjectId: projectCombinationId("other") });
  assert.notEqual(combination, project);
  assert.equal(current(), combination);
  store.getState().activateTab(project);
  assert.equal(current(), project);
});

test("rejects Web, settings, stale shell or tab, and remote routes even before attachment", () => {
  const store = createTabStore(null);
  store.getState().addTab("/repo");
  const state = store.getState();
  for (const change of [
    { isDesktop: false },
    { isSettingsTabActive: true },
    { workspaceShellPath: "/previous" },
    { workspaceIdentity: "remote" },
    { workspaceRemoteSessionId: "resolved-session" },
  ]) {
    assert.equal(resolveLspActivationTabId(state, { ...source, ...change }), null);
  }
  for (const change of [
    { activeTabId: "closed" },
    { activeWorkspacePath: null },
    { activeWorkspacePath: "/previous" },
    { activeWorkspaceIdentity: "remote" },
  ]) {
    assert.equal(resolveLspActivationTabId({ ...state, ...change }, source), null);
  }
  const tab = state.tabs[0];
  assert.ok(tab?.kind === "workspace");
  for (const options of [
    { workspaceIdentity: "remote" },
    { remoteSessionId: "session" },
    { remoteTarget: { kind: "wsl" } },
    { remoteHistoryId: "history" },
    { workspacePurpose: "conversation" },
    { availability: "unavailable-local-directory" },
  ] as const) {
    assert.equal(
      resolveLspActivationTabId({ ...state, tabs: [{ ...tab, ...options }] }, source),
      null,
    );
  }
});

test("defer until visible and focused; do not replay on focus, reconnect or stale callbacks", () => {
  const store = createTabStore(null);
  const id = store.getState().addTab("/repo");
  let focused = false;
  const doc = Object.assign(new EventTarget(), { hidden: true, hasFocus: () => focused });
  const win = new EventTarget();
  const calls: unknown[] = [];
  let service = {
    notifyLspWorkspaceActivated: async (request: unknown) => {
      calls.push(request);
    },
  };
  const watch = () => watchLspWorkspaceActivation(store, id, "/repo", () => service, doc, win);
  const dispose = watch();
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls.length, 0);
  focused = true;
  win.dispatchEvent(new Event("focus"));
  assert.deepEqual(calls, [{ workspacePath: "/repo" }]);
  const nextCalls: unknown[] = [];
  service = {
    notifyLspWorkspaceActivated: async (request: unknown) => {
      nextCalls.push(request);
    },
  };
  win.dispatchEvent(new Event("focus"));
  dispose();
  focused = false;
  const cancel = watch();
  cancel();
  focused = true;
  win.dispatchEvent(new Event("focus"));
  focused = false;
  const stale = watch();
  store.getState().openSettingsTab();
  focused = true;
  win.dispatchEvent(new Event("focus"));
  stale();
  assert.deepEqual(calls, [{ workspacePath: "/repo" }]);
  assert.equal(nextCalls.length, 0);
  const nextId = store.getState().addTab("/next");
  watchLspWorkspaceActivation(store, nextId, "/next", () => service, doc, win)();
  assert.deepEqual(nextCalls, [{ workspacePath: "/next" }]);
});

test("foreground signal tolerates missing methods and synchronous or rejected old Host RPCs", async () => {
  const store = createTabStore(null);
  const id = store.getState().addTab("/repo");
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  const win = new EventTarget();
  const fail = () => {
    throw new Error("unknown method");
  };
  for (const service of [
    {},
    { notifyLspWorkspaceActivated: fail },
    { notifyLspWorkspaceActivated: async () => fail() },
  ]) {
    watchLspWorkspaceActivation(store, id, "/repo", () => service, doc, win)();
  }
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test("closing settings and returning to the same tab and Host service does not re-fire duplicate member RPCs", () => {
  const store = createTabStore(null);
  const id = store.getState().addTab("/repo");
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  const win = new EventTarget();
  const calls: string[] = [];
  const stableService = {
    notifyLspWorkspaceActivated: async ({ workspacePath }: { workspacePath: string }) => {
      calls.push(workspacePath);
    },
  };

  watchLspWorkspaceActivation(store, id, "/repo", () => stableService, doc, win, [
    "/repo",
    "/pkg-a",
    "/pkg-b",
  ])();
  assert.deepEqual(calls, ["/repo", "/pkg-a", "/pkg-b"]);

  // Simulate opening and closing Settings (hook re-mounts with same Host service instance).
  store.getState().openSettingsTab();
  store.getState().returnFromSettings();
  watchLspWorkspaceActivation(store, id, "/repo", () => stableService, doc, win, [
    "/repo",
    "/pkg-a",
    "/pkg-b",
  ])();
  assert.deepEqual(calls, ["/repo", "/pkg-a", "/pkg-b"]);

  // Reconnected Host provides a new service instance -> re-notifies cleanly.
  const reconnectedCalls: string[] = [];
  const reconnectedService = {
    notifyLspWorkspaceActivated: async ({ workspacePath }: { workspacePath: string }) => {
      reconnectedCalls.push(workspacePath);
    },
  };
  watchLspWorkspaceActivation(store, id, "/repo", () => reconnectedService, doc, win, [
    "/repo",
    "/pkg-a",
  ])();
  assert.deepEqual(reconnectedCalls, ["/repo", "/pkg-a"]);

  // Switching to another workspace B and returning to A MUST re-notify Host so Cargo.lock edits are rechecked.
  const idB = store.getState().addTab("/repo-b");
  watchLspWorkspaceActivation(store, idB, "/repo-b", () => stableService, doc, win, ["/repo-b"])();
  store.getState().activateTab(id);
  watchLspWorkspaceActivation(store, id, "/repo", () => stableService, doc, win, [
    "/repo",
    "/pkg-a",
    "/pkg-b",
  ])();
  assert.deepEqual(calls, ["/repo", "/pkg-a", "/pkg-b", "/repo-b", "/repo", "/pkg-a", "/pkg-b"]);
});
