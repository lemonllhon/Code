import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { createWorktreeService } from "#src/domains/workspace-git/worktree/node.js";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createProjectExecutionSetService } from "./node.js";
import { handleWorktreeRequest } from "#src/domains/session/agent-host/worktreeRequests.js";

test("all checkouts exist before any environment preparation; one failure never skips another repository", async (t) => {
  const f = await executionSetFixture(t);
  const worktrees = createWorktreeService(f.options);
  const phases: { checkoutOnly?: boolean; path: string }[] = [];
  const setupOptions = {
    ...f.options,
    validate: async (cwd: string) => {
      assert.equal(phases.filter((entry) => entry.checkoutOnly).length, 2);
      assert.ok(cwd);
      return { exitCode: 1, output: "fixture dependency failure" };
    },
  };
  const runner = createWorktreeService(setupOptions);
  worktrees.prepareOwnedBinding = async (request) => {
    phases.push({ checkoutOnly: request.checkoutOnly, path: request.workspacePath });
    return runner.prepareOwnedBinding({ ...request, setupCommands: ["prepare"] });
  };
  const owner = createProjectExecutionSetService({ dataDir: join(f.root, "sets"), worktrees });
  const failed = await owner.prepare({
    operationId: "decisions",
    name: "Project",
    recoveryVersion: 1,
    projectContext: projectContextForDefinition(
      {
        id: "project",
        name: "Project",
        primaryFolderPath: f.repositories[0]!,
        sourceFolderPaths: f.repositories,
      },
      { workspacePath: f.repositories[0]! },
    ),
  });
  assert.equal(failed.status, "failed");
  assert.deepEqual(
    phases.map((phase) => phase.checkoutOnly),
    [true, true, false, false],
  );
  assert.ok(
    failed.repositories.every(
      (repo) =>
        repo.checkoutCreated && repo.bindingId && repo.environmentStatus === "needsDecision",
    ),
  );
  const target = { ...failed.origin, executionSetId: failed.id };
  let views = await owner.bindings(target);
  const member = views.find(
    (view) => view.binding?.originalWorkspacePath !== failed.origin.workspacePath,
  )!.binding!;
  const decision = {
    workspacePath: member.originalWorkspacePath,
    bindingId: member.id,
    decisionId: "member-repair",
    issueRevision: member.recovery!.issueRevision,
  };
  await worktrees.resolvePreparation({ ...decision, action: "repair" });
  const repair = await handleWorktreeRequest(
    "worktree/claimPreparationRepair",
    { ...decision, sessionId: "member-repair-session" },
    failed.origin,
    worktrees,
    owner,
  );
  assert.ok(repair);
  const permit = (await handleWorktreeRequest(
    "checkout/acquireWriter",
    {
      workspacePath: member.workspacePath,
      requestId: "repair-writer",
      sessionId: "member-repair-session",
      repair: {
        kind: "preparation",
        bindingId: member.id,
        decisionId: decision.decisionId,
        issueRevision: decision.issueRevision,
        originWorkspacePath: member.originalWorkspacePath,
      },
    },
    failed.origin,
    worktrees,
    owner,
  )) as { permitId: string };
  await handleWorktreeRequest(
    "checkout/releaseWriter",
    { permitId: permit.permitId, sessionId: "member-repair-session" },
    failed.origin,
    worktrees,
    owner,
  );
  await worktrees.resolvePreparation({
    ...decision,
    action: "repairFailed",
    repairSessionId: "member-repair-session",
  });
  views = await owner.bindings(target);
  for (const { binding } of views) {
    assert.ok(binding);
    await worktrees.resolvePreparation({
      workspacePath: binding.originalWorkspacePath,
      bindingId: binding.id,
      issueRevision: binding.recovery!.issueRevision,
      decisionId: `skip-${binding.id}`,
      action: "continueLocal",
    });
  }
  const ready = await owner.retry({ ...target, operationId: failed.requestId });
  assert.equal(ready.status, "ready", ready.error);
  assert.deepEqual(
    ready.repositories.map((repo) => repo.bindingId),
    failed.repositories.map((repo) => repo.bindingId),
  );
});

test("an unresolved preflight member does not prevent verified repositories from being created", async (t) => {
  const f = await executionSetFixture(t);
  const worktrees = createWorktreeService(f.options);
  const inspect = worktrees.inspectOwnedRepository;
  let unavailable = true;
  worktrees.inspectOwnedRepository = async (request) => {
    if (request.workspacePath === f.repositories[0] && unavailable)
      throw new Error("fixture repository unavailable");
    return inspect(request);
  };
  const owner = createProjectExecutionSetService({ dataDir: join(f.root, "sets"), worktrees });
  const failed = await owner.prepare({
    operationId: "partial-plan",
    name: "Project",
    recoveryVersion: 1,
    projectContext: projectContextForDefinition(
      {
        id: "project",
        name: "Project",
        primaryFolderPath: f.repositories[0]!,
        sourceFolderPaths: f.repositories,
      },
      { workspacePath: f.repositories[0]! },
    ),
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.preflightFailures?.length, 1);
  assert.equal(failed.repositories.length, 1);
  assert.equal(failed.repositories[0]?.status, "ready");
  const previousId = failed.repositories[0]!.bindingId;
  unavailable = false;
  const ready = await owner.retry({
    ...failed.origin,
    executionSetId: failed.id,
    operationId: failed.requestId,
  });
  assert.equal(ready.status, "ready", ready.error);
  assert.equal(ready.repositories.length, 2);
  assert.ok(ready.repositories.some((repo) => repo.bindingId === previousId));
});
