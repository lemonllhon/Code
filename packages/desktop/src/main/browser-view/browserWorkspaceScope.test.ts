import assert from "node:assert/strict";
import test from "node:test";
import { resolveBrowserOwnerWorkspaceKey } from "./browserWorkspaceScope.js";

test("explicit origin owner key wins over execution identity for a worktree browser", () => {
  assert.equal(
    resolveBrowserOwnerWorkspaceKey({
      workspaceKey: "remote-origin",
      workspacePath: "/fixture/checkouts/task",
      workspaceIdentity: "remote-execution",
      sessionId: "task",
    }),
    "remote-origin",
  );
});

test("older requests preserve identity, local path and session fallback", () => {
  assert.equal(
    resolveBrowserOwnerWorkspaceKey({
      sessionId: "task",
      workspaceKey: "",
      workspaceIdentity: " remote-execution ",
    }),
    "remote-execution",
  );
  assert.equal(
    resolveBrowserOwnerWorkspaceKey({
      sessionId: "task",
      workspaceIdentity: " ",
      workspacePath: "/fixture/repo",
    }),
    "/fixture/repo",
  );
  assert.equal(resolveBrowserOwnerWorkspaceKey({ sessionId: "task" }), "task");
  assert.equal(
    resolveBrowserOwnerWorkspaceKey({ sessionId: "task", workspaceKey: "/fixture/project " }),
    "/fixture/project ",
  );
});
