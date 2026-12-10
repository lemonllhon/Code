import assert from "node:assert/strict";
import test from "node:test";
import { applySelectionSideChatCreation } from "./selectionSideChatCreation.js";
import type { WorkspaceSidePaneState } from "@/features/app-shell/model/workspaceSidePane.js";

const scope = {
  workspacePath: "/fixture",
  workspaceIdentity: "host-a",
  parentSessionId: "parent",
  remoteSessionId: "attachment-a",
};
test("creation reserves immediately, binds the same slot and does not steal selection after switching away", () => {
  const creating = {
    ...scope,
    commandId: "command",
    status: "creating" as const,
    firstInput: false,
  };
  const state = applySelectionSideChatCreation(null, creating)!;
  assert.equal(state.tabs[0]?.type, "selection-side-chat-pending");
  assert.equal(applySelectionSideChatCreation(state, creating)?.tabs.length, 1);
  const other: WorkspaceSidePaneState = {
    tabs: [
      ...state.tabs,
      { type: "git", id: "git", ownerTaskId: "parent", workspaceKey: "host-a" },
    ],
    activeTabId: "git",
  };
  const ready = applySelectionSideChatCreation(other, {
    ...creating,
    status: "resolved",
    childSessionId: "child",
  })!;
  assert.equal(ready.tabs[0]?.id, state.tabs[0]?.id);
  assert.equal(ready.tabs[0]?.type, "selection-side-chat");
  assert.equal(ready.activeTabId, "git");
});
test("dismissed creation stays closed; uncertain and failed results stay scoped and visible", () => {
  const creating = {
    ...scope,
    commandId: "command",
    status: "creating" as const,
    firstInput: false,
  };
  const state = applySelectionSideChatCreation(null, creating)!;
  const uncertain = applySelectionSideChatCreation(state, { ...creating, status: "unconfirmed" })!;
  assert.equal(
    uncertain.tabs[0]?.type === "selection-side-chat-pending" && uncertain.tabs[0].status,
    "unconfirmed",
  );
  assert.equal(
    applySelectionSideChatCreation(null, {
      ...creating,
      status: "resolved",
      childSessionId: "child",
    }),
    null,
  );
  assert.equal(
    applySelectionSideChatCreation(state, {
      ...creating,
      workspaceIdentity: "host-b",
      status: "resolved",
      childSessionId: "child",
    }),
    state,
  );
});
