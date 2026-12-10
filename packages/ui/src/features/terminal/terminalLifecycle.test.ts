import assert from "node:assert/strict";
import test from "node:test";
import type { IServiceAccessor } from "@lcode/services";
import {
  openTerminalSidePane,
  stampSidePaneTabsOwnership,
} from "@/features/app-shell/model/workspaceSidePane.js";
import {
  cleanupTaskEndedSidePaneTabs,
  promoteDraftSidePaneOwnership,
  releaseDraftOwnedTerminalSidePaneTabs,
} from "./sidePaneTerminalLifecycle.js";
import {
  sidePaneTerminalSessionRegistry as registry,
  type SidePaneTerminalSessionEntry,
} from "./sidePaneTerminalSessionRegistry.js";
import {
  closeTerminalSession,
  createTerminalSession,
  createWorkspaceTerminalState,
  getTerminalSessionCloseAction,
  type TerminalPanelState,
} from "./terminalPanelState.js";

const fakeServices = {} as IServiceAccessor;

function registerFakeSidePanePty(tabId: string, workspaceKey: string, disposed: string[]): void {
  registry.register(tabId, {
    key: tabId,
    workspaceKey,
    hostEl: { remove() {} },
    dispose: () => {
      disposed.push(tabId);
    },
  } as SidePaneTerminalSessionEntry);
}

test("bottom terminal tab × destroys the last remaining session and signals panel collapse", () => {
  const { session: first } = createWorkspaceTerminalState({
    workspaceKey: "ws-1",
    services: fakeServices,
    cwd: "/ws-1",
  });
  const second = createTerminalSession({
    workspaceKey: "ws-1",
    services: fakeServices,
    cwd: "/ws-1",
    index: 2,
  });
  let state: TerminalPanelState = {
    sessions: { [first.id]: first, [second.id]: second },
    workspaces: {
      "ws-1": {
        sessionIds: [first.id, second.id],
        activeSessionId: second.id,
      },
    },
  };

  assert.equal(getTerminalSessionCloseAction(state, second.id), "close-session");
  state = closeTerminalSession(state, second.id);
  assert.deepEqual(Object.keys(state.sessions), [first.id]);
  assert.equal(state.workspaces["ws-1"]?.activeSessionId, first.id);

  assert.equal(getTerminalSessionCloseAction(state, first.id), "close-panel");
  state = closeTerminalSession(state, first.id);
  assert.deepEqual(state.sessions, {});
  assert.deepEqual(state.workspaces, {});
});

test("side-pane terminal migrates on draft promotion and releases PTY on draft discard or task archive/delete", () => {
  registry.clearForTest();
  const disposed: string[] = [];

  // 1. Open terminal in unpromoted draft (ownerTaskId = null) -> promote to task-101.
  let state = stampSidePaneTabsOwnership(
    openTerminalSidePane(null, { title: "Term 1", cwd: "/ws" }),
    { ownerTaskId: null, workspaceKey: "ws" },
  );
  const promotedTabId = state!.tabs[0]!.id;
  registerFakeSidePanePty(promotedTabId, "ws", disposed);

  state = promoteDraftSidePaneOwnership(state, {
    workspaceKey: "ws",
    draftOwnerId: null,
    promotedTaskId: "task-101",
  });
  assert.equal(state?.tabs[0]?.ownerTaskId, "task-101");
  assert.deepEqual(disposed, []);

  // 2. Open a second terminal in a new unpromoted draft -> discard draft without promotion.
  state = stampSidePaneTabsOwnership(
    openTerminalSidePane(state, { title: "Draft Term", cwd: "/ws" }),
    { ownerTaskId: null, workspaceKey: "ws" },
  );
  const unpromotedTabId = state!.tabs.find((tab) => tab.ownerTaskId === null)!.id;
  registerFakeSidePanePty(unpromotedTabId, "ws", disposed);

  const discarded = releaseDraftOwnedTerminalSidePaneTabs(state, {
    workspaceKey: "ws",
    draftOwnerId: null,
    activeTaskId: null,
  });
  state = discarded.state;
  assert.deepEqual(discarded.releasedTabIds, [unpromotedTabId]);
  assert.deepEqual(disposed, [unpromotedTabId]);
  assert.equal(state?.tabs.length, 1);

  // 3. Archive or delete task-101 -> releases promoted terminal PTY and removes tab.
  const ended = cleanupTaskEndedSidePaneTabs({
    state,
    taskId: "task-101",
    activeTaskId: "task-101",
    isCurrentWorkspace: true,
    closeSelectionRuntime: () => {},
  });
  assert.equal(ended.closedCount, 1);
  assert.equal(ended.state, null);
  assert.deepEqual(disposed, [unpromotedTabId, promotedTabId]);
});
