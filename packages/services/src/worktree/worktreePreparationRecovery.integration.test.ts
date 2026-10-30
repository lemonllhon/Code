import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";
import { worktreeDeclarationDigest } from "./adapters/environment.js";
import type { PreparedWorktreeRuntime } from "./contract.js";

test("local decisions mode does not infer an install from a lockfile", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.repo, "package-lock.json"), "{}");
  await f.command(f.repo, "add", ".");
  await f.command(f.repo, "commit", "-m", "lock fixture");
  const service = createWorktreeService({
    ...f.options,
    validate: async () => {
      assert.fail("Local creation must not install dependencies implicitly");
    },
  });
  const binding = await service.prepare({
    workspacePath: f.repo,
    taskId: "local",
    requestId: "local",
    recoveryVersion: 1,
  });
  assert.equal(binding.status, "ready");
  assert.ok(binding.creationReceipt);
  assert.equal(binding.recovery?.environmentStatus, "ready");
});

test("failed setup retains checkout, decision survives restart, stale decisions cannot overwrite it", async (t) => {
  const f = await fixture(t);
  let failing = true;
  const calls: string[] = [];
  const options = {
    ...f.options,
    validate: async (cwd: string) => {
      calls.push(cwd);
      return { exitCode: failing ? 1 : 0, output: "npm error Missing: fixture from lock file" };
    },
  };
  let service = createWorktreeService(options);
  const binding = await service.prepare({
    workspacePath: f.repo,
    taskId: "failed",
    requestId: "failed",
    recoveryVersion: 1,
    setupCommands: ["npm ci"],
  });
  assert.equal(binding.status, "failed");
  assert.ok(binding.creationReceipt);
  assert.equal(binding.recovery?.issue?.kind, "lockfile");
  service = createWorktreeService(options);
  const request = {
    workspacePath: f.repo,
    bindingId: binding.id,
    issueRevision: binding.recovery!.issueRevision,
    decisionId: "repair-one",
    action: "repair" as const,
    instructions: "修复锁文件",
  };
  const repair = await service.resolvePreparation(request);
  assert.equal(repair.recovery?.environmentStatus, "repairing");
  assert.deepEqual(await service.resolvePreparation(request), repair);
  await assert.rejects(
    service.resolvePreparation({ ...request, decisionId: "competing", action: "retry" }),
    /decision|stale/i,
  );
  await assert.rejects(
    service.resolvePreparation({ ...request, workspaceIdentity: "other" }),
    /scope/i,
  );
  failing = false;
  await service.resolvePreparation({
    ...request,
    action: "claimRepair",
    repairSessionId: "repair-session",
  });
  const verified = await service.resolvePreparation({
    ...request,
    action: "verify",
    repairSessionId: "repair-session",
  });
  assert.equal(verified.status, "ready");
  assert.equal(verified.checkoutPath, binding.checkoutPath);
  assert.equal(calls.length, 2);
  assert.equal(verified.error, undefined);
});

test("managed failure is recoverable and cannot continue as local", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "managed",
    requestId: "managed",
    recoveryVersion: 1,
    environmentPolicy: "managed",
  });
  assert.ok(binding.creationReceipt);
  assert.equal(binding.recovery?.environmentStatus, "needsDecision");
  await assert.rejects(
    f.service.resolvePreparation({
      workspacePath: f.repo,
      bindingId: binding.id,
      issueRevision: binding.recovery!.issueRevision,
      decisionId: "local",
      action: "continueLocal",
    }),
    /managed/i,
  );
});

test("defer preserves checkout and immutable plan; explicit local continue does not rerun setup", async (t) => {
  const f = await fixture(t);
  let calls = 0;
  const options = {
    ...f.options,
    validate: async () => {
      calls++;
      return { exitCode: 1, output: "offline" };
    },
  };
  const service = createWorktreeService(options);
  const params = {
    workspacePath: f.repo,
    taskId: "defer",
    requestId: "defer",
    recoveryVersion: 1 as const,
    setupCommands: ["setup"],
  };
  const binding = await service.prepare(params);
  const decision = {
    workspacePath: f.repo,
    bindingId: binding.id,
    issueRevision: 1,
    decisionId: "later",
    action: "defer" as const,
  };
  assert.equal(
    (await service.resolvePreparation(decision)).recovery?.environmentStatus,
    "deferred",
  );
  const restarted = createWorktreeService(options);
  await assert.rejects(
    restarted.resolvePreparation({
      ...decision,
      decisionId: "stale-other-window",
      action: "repair",
    }),
    /Stale preparation decision/,
  );
  assert.equal((await restarted.prepare({ ...params, retrySetup: true })).status, "failed");
  assert.equal(calls, 1, "A command replay cannot override the user's deferred decision");
  const ready = await restarted.resolvePreparation({
    ...decision,
    decisionId: "continue",
    action: "continueLocal",
    expectedDecisionId: decision.decisionId,
  });
  assert.equal(ready.status, "ready");
  assert.equal(ready.setup?.status, "failed", "Skipping setup must not forge an install receipt");
  assert.equal(calls, 1);
});

test("replacement commands require a new decision and resume in the same checkout", async (t) => {
  const f = await fixture(t);
  const calls: string[] = [];
  const service = createWorktreeService({
    ...f.options,
    validate: async (_cwd, command) => {
      calls.push(command);
      return { exitCode: command === "old" ? 1 : 0, output: "result" };
    },
  });
  const failed = await service.prepare({
    workspacePath: f.repo,
    taskId: "commands",
    requestId: "commands",
    recoveryVersion: 1,
    setupCommands: ["old"],
  });
  const decision = {
    workspacePath: f.repo,
    bindingId: failed.id,
    issueRevision: 1,
    decisionId: "new-commands",
    action: "retry" as const,
    setupCommands: ["new"],
  };
  const ready = await service.resolvePreparation(decision);
  assert.equal(ready.checkoutPath, failed.checkoutPath);
  assert.equal((await service.resolvePreparation(decision)).status, "ready");
  assert.deepEqual(calls, ["old", "new"]);
  await assert.rejects(
    service.resolvePreparation({ ...decision, setupCommands: ["other"] }),
    /different content/,
  );
});

test("managed retry reuses successful environment evidence; changed declarations require a new owner preparation", async (t) => {
  const f = await fixture(t);
  let succeeds = false;
  let prepares = 0;
  let environment: PreparedWorktreeRuntime;
  const service = createWorktreeService({
    ...f.options,
    prepareRuntimeEnvironment: async (request) => {
      prepares++;
      environment = {
        environmentId: "a".repeat(32),
        revision: prepares,
        manifestDigest: `manifest-${prepares}`,
        declarationDigest: await worktreeDeclarationDigest(request.checkoutPath),
        dependenciesPrepared: true,
      };
      return environment;
    },
    resolveRuntimeEnvironment: async () => environment,
    validate: async () => ({ exitCode: succeeds ? 0 : 1, output: "setup" }),
  });
  const failed = await service.prepare({
    workspacePath: f.repo,
    taskId: "managed-retry",
    requestId: "managed-retry",
    recoveryVersion: 1,
    environmentPolicy: "managed",
    setupCommands: ["setup"],
  });
  const decision = {
    workspacePath: f.repo,
    bindingId: failed.id,
    issueRevision: 1,
    decisionId: "retry",
    action: "retry" as const,
  };
  const failedAgain = await service.resolvePreparation(decision);
  assert.equal(prepares, 1, "Retrying setup must not reinstall a verified managed environment");
  await writeFile(
    join(failedAgain.checkoutPath, "package.json"),
    JSON.stringify({ name: "changed", private: true }),
  );
  succeeds = true;
  const ready = await service.resolvePreparation({
    ...decision,
    issueRevision: 2,
    decisionId: "changed-manifest",
  });
  assert.equal(prepares, 2);
  assert.equal(ready.status, "ready");
  assert.equal(ready.environmentRef?.revision, 2);
});
