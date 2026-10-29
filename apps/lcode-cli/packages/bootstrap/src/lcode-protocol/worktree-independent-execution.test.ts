import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { restoreProtocolExecution } from "./worktree-execution.js";

test("independent worktree grandchildren restore through their real parent chain", async () => {
  const root = { workspacePath: "/tree", workspaceKey: "/tree", originWorkspacePath: "/repo", executionBindingId: "binding", independentWorktree: true, bindingReuse: "existing" as const };
  const { bindingReuse: _reuse, ...inherited } = root;
  const child = { ...inherited, bindingOwnerTaskId: "root" };
  const references: Record<string, typeof inherited> = { root, child, grandchild: child };
  const parents: Record<string, string> = { child: "root", grandchild: "child" };
  const aliases: unknown[] = [];
  const binding = { id: "binding", ownerRef: { kind: "worktree", worktreeId: "independent" }, status: "ready", originalWorkspacePath: "/repo", workspacePath: "/tree", checkoutPath: "/tree", sourceFolderPaths: [] };
  const context = {
    deps: { sessionStore: {
      sessionEntries: async ({ sessionID }: { sessionID: string }) => [{ data: references[sessionID] }],
      getSession: async (id: string) => ({ id, path: "/tree", directory: "/tree", parentID: parents[id] }),
    } },
    requestClient: async (method: string, params: Record<string, unknown>) => {
      if (method.includes("prepare")) { aliases.push(params.parentBinding); return binding; }
      return { binding };
    },
  } as unknown as LCodeProtocolAgentServerContext;
  const restored = await restoreProtocolExecution(context, { taskId: "grandchild", workspace: root, persistedWorkspace: root });
  assert.equal(restored.workspace.independentWorktree, true);
  assert.equal(restored.workspace.bindingOwnerTaskId, "root");
  assert.deepEqual(aliases, [
    { bindingId: "binding", bindingOwnerTaskId: undefined, parentTaskId: "root" },
    { bindingId: "binding", bindingOwnerTaskId: undefined, parentTaskId: "child" },
  ]);
  parents.grandchild = "missing";
  await assert.rejects(restoreProtocolExecution(context, { taskId: "grandchild", workspace: root, persistedWorkspace: root }), /persisted parent/);
});
