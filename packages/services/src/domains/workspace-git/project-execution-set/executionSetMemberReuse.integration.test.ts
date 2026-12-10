import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { projectContextForDefinition } from "@lcode/shared";
import { createWorktreeService } from "#src/domains/workspace-git/worktree/node.js";
import { createProjectExecutionSetService } from "./node.js";
import { executionSetFixture } from "./adapters/testFixture.js";

test("member-only chats keep their source, share the checkout and follow the set lifecycle", async (t) => {
  const f = await executionSetFixture(t);
  const stopped: string[] = [];
  const worktrees = createWorktreeService({
    ...f.options,
    memberReuse: {
      admit: (request, binding, register) => owner.admitMemberSession(request, binding, register),
      assert: (binding) => owner.assertMemberExecution(binding),
    },
  });
  const owner = createProjectExecutionSetService({
    dataDir: join(f.root, "sets"),
    worktrees,
    stopSessions: async (snapshot) => {
      stopped.push(...snapshot.sessions.map((s) => s.sessionId));
      return { stopped: true, sessionIds: stopped };
    },
    deleteSessions: async () => {},
  });
  const origin = { workspacePath: f.repositories[0]! };
  const projectContext = projectContextForDefinition(
    {
      id: "joint-project",
      name: "Joint",
      primaryFolderPath: origin.workspacePath,
      sourceFolderPaths: f.repositories,
    },
    origin,
  );
  const set = await owner.prepare({ projectContext, operationId: "prepare", name: "Shared" });
  assert.equal(set.status, "ready", set.error);
  const scope = { ...origin, executionSetId: set.id };
  const binding = (await owner.bindings(scope))[1]!.binding!;
  const request = {
    workspacePath: binding.originalWorkspacePath,
    projectId: "single-project",
    taskId: "member-chat",
    requestId: "reuse",
    parentBinding: { bindingId: binding.id },
  };
  const alias = await worktrees.prepare(request);
  assert.equal(alias.id, binding.id);
  assert.equal(alias.checkoutPath, binding.checkoutPath);
  assert.equal(await f.command(binding.originalWorkspacePath, "branch", "--show-current"), "main");
  assert.equal((await worktrees.list({ workspacePath: binding.originalWorkspacePath })).length, 1);
  assert.equal((await worktrees.prepare(request)).id, binding.id);
  const second = { ...request, taskId: "second-member-chat", requestId: "second" };
  await worktrees.prepare(second);
  const interrupted = { ...request, taskId: "interrupted-chat", requestId: "interrupted" };
  await assert.rejects(
    owner.admitMemberSession(interrupted, binding, async () => {
      throw new Error("injected alias failure");
    }),
    /injected/,
  );
  await worktrees.prepare(interrupted);
  const snapshot = (await owner.get(scope))!;
  assert.equal(snapshot.sessions.length, 3);
  assert.equal(snapshot.sessions[0]!.memberBindingId, binding.id);
  assert.deepEqual(snapshot.sessions[0]!.memberScope, {
    workspacePath: binding.originalWorkspacePath,
  });
  assert.equal(
    (
      await worktrees.getBinding({
        workspacePath: binding.originalWorkspacePath,
        taskId: request.taskId,
      })
    )?.id,
    binding.id,
  );
  await assert.rejects(
    owner.resolveContext({ ...scope, sessionId: request.taskId }),
    /not attached/,
  );
  await assert.rejects(
    owner.acquireExecution({ ...scope, sessionId: request.taskId, ownerId: "wrong-scope" }),
    /not attached/,
  );
  const firstLease = await worktrees.acquireCheckout({
    workspacePath: binding.checkoutPath,
    ownerId: request.taskId,
    mode: "shared",
  });
  const secondLease = await worktrees.acquireCheckout({
    workspacePath: binding.checkoutPath,
    ownerId: second.taskId,
    mode: "shared",
  });
  await worktrees.releaseCheckout({ token: firstLease.token, ownerId: firstLease.ownerId });
  await worktrees.releaseCheckout({ token: secondLease.token, ownerId: secondLease.ownerId });
  await assert.rejects(
    worktrees.prepare({ ...request, workspaceIdentity: "foreign" }),
    /scope|workspace/,
  );
  assert.equal((await owner.archive({ ...scope, operationId: "archive" })).status, "archived");
  assert.deepEqual(stopped.sort(), [request.taskId, second.taskId, interrupted.taskId].sort());
  await assert.rejects(worktrees.prepare({ ...request, taskId: "late" }), /ready|unavailable/);
  await assert.rejects(
    worktrees.assertExecutionAdmission({ workspacePath: binding.checkoutPath }),
    /fenced|ready|unavailable/,
  );
  assert.equal((await owner.restore({ ...scope, operationId: "restore" })).status, "ready");
  await worktrees.prepare({ ...request, requestId: "reconnect" });
  const views = await owner.bindings(scope);
  assert.equal(
    views[0]!.binding!.consumers?.some((c) => c.owner.kind === "session"),
    false,
  );
  assert.equal(
    views[1]!.binding!.consumers?.some(
      (c) => c.owner.kind === "session" && c.owner.sessionId === request.taskId,
    ),
    true,
  );
  await owner.delete!({
    ...scope,
    expectedRevision: (await owner.get(scope))!.revision,
    operationId: "delete",
  });
  assert.equal(await owner.get(scope), null);
  assert.equal(
    (
      await worktrees.getBinding({
        workspacePath: binding.originalWorkspacePath,
        taskId: request.taskId,
      })
    )?.status,
    "deleted",
  );
});
