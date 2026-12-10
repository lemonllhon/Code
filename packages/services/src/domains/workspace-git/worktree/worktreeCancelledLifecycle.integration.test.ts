import assert from "node:assert/strict";
import test from "node:test";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";

const ENV_ID = "a".repeat(32);

test("cancelled session-draft worktree can resume to ready without replaying unresumed prepare, and managed runtime uses incremented resume generation", async (t) => {
  const f = await fixture(t);
  let enteredRuntime!: () => void;
  let releaseRuntime!: () => void;
  const runtimeStarted = new Promise<void>((resolve) => {
    enteredRuntime = resolve;
  });
  let runtimeGate = new Promise<void>((resolve) => {
    releaseRuntime = resolve;
  });
  const runtimeRequests: Array<{ requestId: string; cancel?: boolean }> = [];

  const service = createWorktreeService({
    ...f.options,
    prepareRuntimeEnvironment: async (params) => {
      runtimeRequests.push({ requestId: params.requestId, cancel: params.cancel });
      if (params.cancel) {
        return { environmentId: ENV_ID, revision: 0, manifestDigest: "digest-0" };
      }
      if (params.requestId === "req-draft-1") {
        enteredRuntime();
        await runtimeGate;
        throw new Error("runtime preparation cancelled");
      }
      return { environmentId: ENV_ID, revision: 1, manifestDigest: "digest-1" };
    },
    resolveRuntimeEnvironment: async () => ({
      environmentId: ENV_ID,
      revision: 1,
      manifestDigest: "digest-1",
    }),
    validate: async () => ({ exitCode: 0, output: "setup ok" }),
  });

  const request = {
    workspacePath: f.repo,
    taskId: "draft-task-1",
    requestId: "req-draft-1",
    taskName: "查询已开机列表",
    environmentPolicy: "managed" as const,
    setupCommands: ["echo setup"],
  };

  const firstAttempt = service.prepare(request);
  const rejected = assert.rejects(firstAttempt, /cancelled/i);
  await runtimeStarted;
  await service.prepare({ ...request, cancel: true });
  releaseRuntime();
  await rejected;

  const cancelled = await service.getBinding({ workspacePath: f.repo, taskId: "draft-task-1" });
  assert.equal(cancelled?.status, "cancelled");

  // Un-resumed prepare with the original requestId must remain rejected.
  await assert.rejects(service.prepare(request), /cancelled/i);

  // Explicit resumePreparation completes setup with a fresh runtime generation and reaches ready.
  runtimeGate = Promise.resolve();
  const resumed = await service.resumePreparation({
    workspacePath: f.repo,
    bindingId: cancelled!.id,
  });
  assert.equal(resumed.status, "ready");
  assert.equal(resumed.preparation?.stage, "ready");
  assert.ok(runtimeRequests.some((entry) => entry.requestId === "req-draft-1" && entry.cancel));
  assert.ok(
    runtimeRequests.some((entry) => entry.requestId === "req-draft-1:resume:1" && !entry.cancel),
  );
});

test("pre-checkout cancelled worktree with explicit branchName can be resumed or deleted when branch was never created, while external branch remains protected", async (t) => {
  const f = await fixture(t);
  let releaseInspect!: () => void;
  const origRun = f.options.git.run.bind(f.options.git);
  const inspectStarted = new Promise<void>((resolve) => {
    let intercepted = false;
    f.options.git.run = async (input) => {
      if (
        !intercepted &&
        input.args[0] === "show-ref" &&
        input.args[2] === "refs/heads/custom/cancelled-pre-add"
      ) {
        intercepted = true;
        resolve();
        await new Promise<void>((r) => {
          releaseInspect = r;
        });
      }
      return origRun(input);
    };
  });

  const createPromise = f.service.createWorkspace({
    workspacePath: f.repo,
    requestId: "pre-checkout-cancel",
    branchName: "custom/cancelled-pre-add",
    setupCommands: [],
  });
  const createRejected = assert.rejects(createPromise, /cancelled/i);
  await inspectStarted;
  await f.service.createWorkspace({
    workspacePath: f.repo,
    requestId: "pre-checkout-cancel",
    branchName: "custom/cancelled-pre-add",
    setupCommands: [],
    cancel: true,
  });
  releaseInspect();
  await createRejected;

  const bindings = await f.service.list({ workspacePath: f.repo });
  const target = bindings.find((item) => item.branch === "custom/cancelled-pre-add");
  assert.ok(target);
  assert.equal(target.status, "cancelled");
  assert.equal(target.ownedBranch, false);

  // If an external user created a branch with the same name, discard MUST still refuse deleting it.
  await f.command(f.repo, "branch", "custom/cancelled-pre-add");
  await assert.rejects(
    f.service.archive({
      bindingId: target.id,
      requestId: "discard-blocked",
      discard: { branch: target.branch, checkoutPath: target.checkoutPath },
    }),
    /ownership/i,
  );
  await f.command(f.repo, "branch", "-D", "custom/cancelled-pre-add");

  // Once no external branch exists, pre-checkout cancelled worktree deletes cleanly and frees the branch name.
  const deleted = await f.service.archive({
    bindingId: target.id,
    requestId: "discard-clean",
    discard: { branch: target.branch, checkoutPath: target.checkoutPath },
  });
  assert.equal(deleted.status, "deleted");
});
