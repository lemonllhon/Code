import assert from "node:assert/strict";
import test from "node:test";
import {
  lcodeProtocolMethods,
  projectContextForDefinition,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { ProtocolRequestError, type LCodeProtocolAgentServerContext } from "./server-types.js";
import { restoreProtocolExecution } from "./worktree-execution.js";
import { buildWorkspaceRef } from "./workspace.js";

function fixture() {
  const origin = { workspacePath: "/project" };
  const tree = buildWorkspaceRef({ workspacePath: "/tree" });
  const executionSetId = "a".repeat(32);
  const ref = {
    executionSetId,
    projectId: "project",
    origin,
    bindings: [{ repositoryId: "b".repeat(32), bindingId: "c".repeat(32), workspacePath: "/tree" }],
  };
  const root = { ...tree, executionSetRef: ref };
  const child = { ...root, bindingOwnerTaskId: "root" };
  const bindings: Record<string, LCodeWorkspaceRef | undefined> = {
    root,
    child,
    grandchild: child,
  };
  const parents: Record<string, string> = { child: "root", grandchild: "child" };
  const attached = new Set(["root"]);
  const requests: [string, string][] = [];
  const scope = {
    ...projectContextForDefinition(
      {
        id: "project",
        name: "Project",
        primaryFolderPath: "/project",
        sourceFolderPaths: ["/project"],
      },
      origin,
    ),
    execution: { workspacePath: tree.workspacePath },
    executionSetId,
  };
  const context = {
    deps: {
      sessionStore: {
        sessionEntries: async ({ sessionID }: { sessionID: string }) =>
          bindings[sessionID] ? [{ data: bindings[sessionID] }] : [],
        getSession: async (id: string) =>
          bindings[id] && {
            id,
            path: tree.workspacePath,
            directory: tree.workspacePath,
            parentID: parents[id],
          },
      },
    },
    requestClient: async (method: string, { sessionId }: { sessionId: string }) => {
      requests.push([method, sessionId]);
      if (method === lcodeProtocolMethods.sessionRequestRuntimePreferences) {
        if (!attached.has(sessionId))
          throw new ProtocolRequestError(-32603, "Not attached", {
            reasonCode: "guard.worktreeRecoveryRequired",
            message: "Not attached",
            missingSessionAttachment: true,
          });
        return { projectContext: scope };
      }
      if (method === "executionSet/resolveExecution") assert.ok(attached.has(sessionId));
      else if (method === "executionSet/prepareExecution") attached.add(sessionId);
      else assert.fail(`unexpected request ${method}`);
      return { reference: ref, context: scope };
    },
  } as unknown as LCodeProtocolAgentServerContext;
  return {
    attached,
    requests,
    bindings,
    parents,
    ref,
    restore: (taskId: string) =>
      restoreProtocolExecution(context, { taskId, workspace: tree, persistedWorkspace: tree }),
  };
}

test("a fork can prove its original workset through the real persisted parent chain", async () => {
  const f = fixture();
  const restored = await f.restore("grandchild");
  assert.deepEqual(restored.workspace.executionSetRef, f.ref);
  assert.deepEqual(f.requests, [
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "grandchild"],
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "child"],
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "root"],
    ["executionSet/resolveExecution", "root"],
    ["executionSet/prepareExecution", "grandchild"],
  ]);
  assert.equal(f.attached.has("child"), false);
  assert.equal(f.attached.has("grandchild"), true);
});

test("a registered fork restores on its own when the parent is gone", async () => {
  const f = fixture();
  f.attached.add("child");
  delete f.bindings.root;
  await f.restore("child");
  assert.deepEqual(f.requests, [
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "child"],
    ["executionSet/prepareExecution", "child"],
  ]);
});

test("a stale inherited binding cannot attach to the original workset", async () => {
  const f = fixture();
  f.bindings.child = {
    ...f.bindings.child!,
    executionSetRef: { ...f.ref, bindings: [{ ...f.ref.bindings[0]!, bindingId: "d".repeat(32) }] },
  };
  await assert.rejects(f.restore("child"), /Not attached/);
  assert.deepEqual(f.requests, [[lcodeProtocolMethods.sessionRequestRuntimePreferences, "child"]]);
  assert.equal(f.attached.has("child"), false);
});

test("a cycle in the persisted parent chain cannot register either fork", async () => {
  const f = fixture();
  f.parents.child = "grandchild";
  await assert.rejects(f.restore("grandchild"), /Not attached/);
  assert.deepEqual(f.requests, [
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "grandchild"],
    [lcodeProtocolMethods.sessionRequestRuntimePreferences, "child"],
  ]);
  assert.deepEqual([...f.attached], ["root"]);
});
