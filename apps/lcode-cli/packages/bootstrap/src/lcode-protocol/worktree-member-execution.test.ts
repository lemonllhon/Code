import assert from "node:assert/strict";
import test from "node:test";
import { lcodeProtocolMethods, type WorktreeExecutionBinding } from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { prepareProtocolExecution, restoreProtocolExecution } from "./worktree-execution.js";

test("member reuse persists exact owner and restores its own alias through set admission", async () => {
  const binding: WorktreeExecutionBinding = {
    id: "binding",
    ownerRef: {
      kind: "executionSet",
      executionSetId: "a".repeat(32),
      repositoryId: "b".repeat(32),
    },
    requestId: "set-prepare",
    originalWorkspacePath: "/repo",
    workspacePath: "/tree",
    repositoryRoot: "/repo",
    commonDirectory: "/repo/.git",
    checkoutPath: "/tree",
    branch: "task/shared",
    baseCommit: "abc",
    targetBranch: "main",
    sourceFolderPaths: ["/tree"],
    status: "ready",
    createdAt: "now",
    updatedAt: "now",
  };
  const original = { workspacePath: "/repo", workspaceKey: "/repo" };
  const context = {
    requestClient: async () => binding,
  } as unknown as LCodeProtocolAgentServerContext;
  const prepared = await prepareProtocolExecution(context, {
    workspace: original,
    taskId: "member-chat",
    requestId: "prepare",
    execution: { mode: "worktree", existingBinding: { bindingId: binding.id } },
  });
  assert.equal(prepared.workspace.workspacePath, "/tree");
  assert.equal(prepared.workspace.originWorkspacePath, original.workspacePath);
  assert.equal(prepared.workspace.independentWorktree, undefined);
  assert.equal(prepared.workspace.executionSetRef, undefined);
  assert.equal(prepared.workspace.executionSetMember?.executionSetId, "a".repeat(32));
  const methods: string[] = [];
  let found = true;
  context.deps = {
    sessionStore: { sessionEntries: async () => [{ data: prepared.workspace }] },
  } as never;
  context.requestClient = (async (method: string, params: { taskId: string }) => {
    assert.equal(params.taskId, "member-chat");
    methods.push(method);
    return method === lcodeProtocolMethods.worktreePrepareExecution
      ? binding
      : { binding: found ? binding : null };
  }) as never;
  const restored = await restoreProtocolExecution(context, {
    workspace: original,
    persistedWorkspace: prepared.workspace,
    taskId: "member-chat",
  });
  assert.deepEqual(restored.workspace.executionSetMember, prepared.workspace.executionSetMember);
  assert.equal(methods.length, 2);
  const swapped = {
    ...prepared.workspace,
    executionSetMember: { ...prepared.workspace.executionSetMember!, repositoryId: "c".repeat(32) },
  };
  context.deps = { sessionStore: { sessionEntries: async () => [{ data: swapped }] } } as never;
  await assert.rejects(
    restoreProtocolExecution(context, {
      workspace: original,
      persistedWorkspace: swapped,
      taskId: "member-chat",
    }),
    /unavailable/,
  );
  context.deps = {
    sessionStore: { sessionEntries: async () => [{ data: prepared.workspace }] },
  } as never;
  found = false;
  await assert.rejects(
    restoreProtocolExecution(context, {
      workspace: original,
      persistedWorkspace: prepared.workspace,
      taskId: "member-chat",
    }),
    /unavailable/,
  );
});
