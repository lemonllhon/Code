import assert from "node:assert/strict";
import test from "node:test";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";
import { handleWorktreeRequest } from "#src/domains/session/agent-host/worktreeRequests.js";

test("repair-only writer is bound to the decision, session, checkout and Host; settlement verifies actual setup", async (t) => {
  const f = await fixture(t);
  let succeeds = false;
  const service = createWorktreeService({
    ...f.options,
    validate: async () => ({ exitCode: succeeds ? 0 : 1, output: "setup failed" }),
  });
  const scope = { workspacePath: f.repo };
  const failed = await service.prepare({
    ...scope,
    taskId: "business",
    requestId: "business",
    recoveryVersion: 1,
    setupCommands: ["setup"],
  });
  const decision = {
    ...scope,
    bindingId: failed.id,
    issueRevision: failed.recovery!.issueRevision,
    decisionId: "ai",
  };
  await service.resolvePreparation({ ...decision, action: "repair" });
  const repair = (await handleWorktreeRequest(
    "worktree/claimPreparationRepair",
    { ...decision, sessionId: "repair" },
    scope,
    service,
  )) as Record<string, unknown>;
  const request = {
    workspacePath: failed.workspacePath,
    requestId: "writer",
    sessionId: "repair",
    repair: {
      kind: "preparation",
      bindingId: failed.id,
      issueRevision: decision.issueRevision,
      decisionId: "ai",
      originWorkspacePath: f.repo,
    },
  };
  assert.equal(repair.kind, "preparation");
  await assert.rejects(
    handleWorktreeRequest(
      "checkout/acquireWriter",
      { workspacePath: failed.workspacePath, requestId: "bypass", sessionId: "ordinary" },
      { workspacePath: failed.workspacePath },
      service,
    ),
    /verified worktree/,
  );
  await assert.rejects(
    handleWorktreeRequest(
      "checkout/acquireWriter",
      { ...request, sessionId: "other" },
      scope,
      service,
    ),
    /claimed decision/,
  );
  await assert.rejects(
    handleWorktreeRequest(
      "checkout/acquireWriter",
      { ...request, workspacePath: f.repo },
      scope,
      service,
    ),
    /claimed decision/,
  );
  const permit = (await handleWorktreeRequest(
    "checkout/acquireWriter",
    request,
    scope,
    service,
  )) as { permitId: string };
  await assert.rejects(
    service.resolvePreparation({ ...decision, action: "repairFailed", repairSessionId: "repair" }),
    /busy|writer|checkout/i,
  );
  await handleWorktreeRequest(
    "checkout/releaseWriter",
    { permitId: permit.permitId, sessionId: "repair" },
    scope,
    service,
  );
  const unresolved = (await handleWorktreeRequest(
    "worktree/settlePreparationRepair",
    { ...decision, sessionId: "repair", success: true },
    scope,
    service,
  )) as typeof failed;
  assert.equal(
    unresolved.status,
    "failed",
    "A successful AI turn cannot bypass the setup verifier",
  );
  assert.equal(unresolved.recovery?.issueRevision, 2);
  assert.equal(unresolved.recovery?.history?.at(-1)?.decisionId, decision.decisionId);
  succeeds = true;
  const ready = await service.resolvePreparation({
    ...decision,
    issueRevision: 2,
    decisionId: "retry",
    action: "retry",
  });
  assert.equal(ready.status, "ready");
  await assert.rejects(
    handleWorktreeRequest("checkout/acquireWriter", request, scope, service),
    /claimed decision/,
  );
});

test("cancelling the original task fences late repair settlement without removing its checkout", async (t) => {
  const f = await fixture(t);
  const service = createWorktreeService({
    ...f.options,
    validate: async () => ({ exitCode: 1, output: "offline" }),
  });
  const request = {
    workspacePath: f.repo,
    taskId: "cancel-original",
    requestId: "cancel-original",
    recoveryVersion: 1 as const,
    setupCommands: ["setup"],
  };
  const binding = await service.prepare(request);
  const decision = {
    workspacePath: f.repo,
    bindingId: binding.id,
    issueRevision: 1,
    decisionId: "repair-cancel",
  };
  await service.resolvePreparation({ ...decision, action: "repair" });
  await service.resolvePreparation({
    ...decision,
    action: "claimRepair",
    repairSessionId: "repair",
  });
  assert.equal((await service.prepare({ ...request, cancel: true })).status, "cancelled");
  await assert.rejects(
    service.resolvePreparation({ ...decision, action: "verify", repairSessionId: "repair" }),
    /cancelled/,
  );
  assert.match(
    await f.command(f.repo, "worktree", "list", "--porcelain"),
    new RegExp(binding.branch),
  );
});

test("unclaimed repair can be ended explicitly and duplicate retry runs its failed step once", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const service = createWorktreeService({
    ...f.options,
    validate: async () => ({ exitCode: ++calls === 1 ? 1 : 0, output: "fixture" }),
  });
  const binding = await service.prepare({
    workspacePath: f.repo,
    taskId: "duplicate",
    requestId: "duplicate",
    recoveryVersion: 1,
    setupCommands: ["setup"],
  });
  const decision = {
    workspacePath: f.repo,
    bindingId: binding.id,
    issueRevision: 1,
    decisionId: "unclaimed",
  };
  await service.resolvePreparation({ ...decision, action: "repair" });
  const ended = await service.resolvePreparation({ ...decision, action: "repairFailed" });
  assert.equal(ended.recovery?.environmentStatus, "needsDecision");
  const retry = {
    ...decision,
    issueRevision: 2,
    decisionId: "retry-once",
    action: "retry" as const,
  };
  const [one, two] = await Promise.all([
    service.resolvePreparation(retry),
    service.resolvePreparation(retry),
  ]);
  assert.equal(one.status, "ready");
  assert.equal(two.status, "ready");
  assert.equal(calls, 2);
});
