import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture } from "./testFixture.js";
import { createWorktreeService } from "./node.js";

test("failed creation never claims an externally created branch with the reserved name", async (t) => {
  const f = await fixture(t);
  for (const branch of ["feature/collision", "lcode/task-collision"]) {
    const service = createWorktreeService({
      ...f.options,
      git: {
        run: async (params) => {
          if (
            params.args[0] === "worktree" &&
            params.args[1] === "add" &&
            params.args.includes(branch)
          ) {
            await f.command(f.repo, "branch", branch);
            return { exitCode: 1, stdout: "", stderr: "fixture branch race" };
          }
          return f.options.git.run(params);
        },
      },
    });
    await assert.rejects(
      service.createWorkspace({
        workspacePath: f.repo,
        requestId: branch,
        branchName: branch,
        setupCommands: [],
      }),
      /branch race/,
    );
    const binding = (await service.list({ workspacePath: f.repo })).find(
      (b) => b.branch === branch,
    )!;
    await assert.rejects(
      service.archive({
        bindingId: binding.id,
        requestId: "discard",
        discard: { branch, checkoutPath: binding.checkoutPath },
      }),
      /ownership/,
    );
    assert.ok(await f.command(f.repo, "rev-parse", `refs/heads/${branch}`));
  }
});

test("standalone creation freezes options, permits aliases and never invents a session", async (t) => {
  const f = await fixture(t);
  const request = {
    workspacePath: f.repo,
    requestId: "standalone",
    branchName: "feature/custom",
    rootDirectory: join(f.root, "trees"),
    directoryName: "readable",
    setupCommands: [],
  };
  const binding = await f.service.createWorkspace(request);
  assert.equal(binding.taskId, undefined);
  assert.equal(binding.ownerRef?.kind, "worktree");
  assert.equal(binding.branch, request.branchName);
  assert.equal(binding.checkoutPath, join(request.rootDirectory, request.directoryName));
  assert.equal((await f.service.createWorkspace(request)).id, binding.id);
  assert.deepEqual(binding.creationRequest, request);
  await f.service.rename({ bindingId: binding.id, displayName: "renamed later" });
  assert.equal((await f.service.createWorkspace(request)).displayName, "renamed later");
  await assert.rejects(f.service.createWorkspace({ ...request, branchName: "different" }));
  const alias = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "real-chat",
    requestId: "chat",
    parentBinding: { bindingId: binding.id },
  });
  assert.equal(alias.id, binding.id);
  const child = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "fork-child",
    requestId: "fork",
    parentBinding: { bindingId: binding.id, parentTaskId: "real-chat" },
  });
  assert.equal(child.id, binding.id);
  assert.equal(child.checkoutPath, alias.checkoutPath);
  const first = await f.service.acquireCheckout({
    workspacePath: alias.checkoutPath,
    ownerId: "real-chat",
    mode: "shared",
  });
  const second = await f.service.acquireCheckout({
    workspacePath: child.checkoutPath,
    ownerId: "fork-child",
    mode: "shared",
  });
  try {
    await assert.rejects(
      f.service.acquireCheckout({
        workspacePath: binding.checkoutPath,
        ownerId: "writer",
        waitMs: 1,
      }),
      /busy/i,
    );
    assert.equal((await f.service.list({ workspacePath: f.repo })).length, 1);
  } finally {
    await f.service.releaseCheckout({ token: first.token, ownerId: first.ownerId });
    await f.service.releaseCheckout({ token: second.token, ownerId: second.ownerId });
  }
  await assert.rejects(
    f.service.prepare({
      workspacePath: f.repo,
      taskId: "unrelated",
      requestId: "unrelated",
      parentBinding: { bindingId: binding.id, parentTaskId: "missing-parent" },
    }),
    /parent is not registered/,
  );
  assert.equal(
    (await f.service.getBinding({ workspacePath: f.repo, taskId: "real-chat" }))?.id,
    binding.id,
  );
  await assert.rejects(
    f.service.prepare({
      workspacePath: f.repo,
      workspaceIdentity: "other",
      taskId: "foreign",
      requestId: "foreign",
      parentBinding: { bindingId: binding.id },
    }),
  );
  await assert.rejects(
    f.service.createWorkspace({ ...request, requestId: "unsafe", directoryName: "../escape" }),
  );
  await assert.rejects(f.service.createWorkspace({ ...request, requestId: "occupied" }));
});

test("project overrides keep inheriting untouched Host settings", async (t) => {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo };
  await f.service.updateManagementSettings({ retainedCount: 2 }, scope);
  await f.service.updateManagementSettings({ autoDeleteEnabled: false });
  assert.equal((await f.service.getManagementSettings(scope)).autoDeleteEnabled, false);
  assert.equal((await f.service.getManagementSettings(scope)).retainedCount, 2);
});

test("automatic retention stays in the created project and ready retries do not trigger cleanup", async (t) => {
  const f = await fixture(t);
  const other = await fixture(t);
  await f.service.updateManagementSettings({ autoDeleteEnabled: false, retainedCount: 1 });
  const a = await f.service.createWorkspace({
    workspacePath: f.repo,
    requestId: "a",
    setupCommands: [],
  });
  const request = { workspacePath: f.repo, requestId: "b", setupCommands: [] };
  await f.service.createWorkspace(request);
  await f.service.updateManagementSettings({ autoDeleteEnabled: true });
  await f.service.createWorkspace({
    workspacePath: other.repo,
    requestId: "other",
    setupCommands: [],
  });
  await f.service.createWorkspace(request);
  assert.equal(
    (await f.service.getBinding({ workspacePath: f.repo, bindingId: a.id }))?.status,
    "ready",
  );
});

test("failed standalone setup survives reopening and retries the frozen request", async (t) => {
  let attempts = 0;
  const f = await fixture(t);
  f.service = createWorktreeService({
    ...f.options,
    validate: async () => ({ exitCode: ++attempts === 1 ? 1 : 0, output: "attempt" }),
  });
  const request = {
    workspacePath: f.repo,
    requestId: "recovery",
    setupCommands: ["prepare fixture"],
  };
  await assert.rejects(f.service.createWorkspace(request), /setup failed/);
  const failed = (await f.service.list({ workspacePath: f.repo }))[0]!;
  assert.equal(failed.status, "failed");
  assert.deepEqual(failed.creationRequest, request);
  await assert.rejects(
    f.service.createWorkspace({ ...request, setupCommands: ["changed"], retrySetup: true }),
    /immutable/,
  );
  assert.equal(
    (await f.service.createWorkspace({ ...failed.creationRequest!, retrySetup: true })).status,
    "ready",
  );
  assert.equal(attempts, 2);
});

test("list and detail share health facts and recovering the original branch heals the view", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "chat",
    requestId: "chat",
  });
  await f.command(binding.checkoutPath, "branch", "-m", "external-change");
  const list = await f.service.list({ workspacePath: f.repo });
  const detail = await f.service.getBinding({ workspacePath: f.repo, taskId: "chat" });
  assert.equal(list[0]?.status, detail?.status);
  assert.equal(detail?.health?.kind, "branch-changed");
  assert.equal(
    (await f.service.getBinding({ workspacePath: f.repo, requestId: "chat" }))?.health?.kind,
    "branch-changed",
  );
  await f.command(binding.checkoutPath, "branch", "-m", binding.branch);
  assert.equal((await f.service.list({ workspacePath: f.repo }))[0]?.status, "ready");
});

test("external attachment preserves files and refuses managed removal and duplicate ownership", async (t) => {
  const f = await fixture(t);
  const path = join(f.root, "external");
  await f.command(f.repo, "worktree", "add", "-b", "external", path);
  await writeFile(join(path, "file.txt"), "external dirty\n");
  const request = { workspacePath: f.repo, requestId: "attach", checkoutPath: path };
  const binding = await f.service.attachWorkspace(request);
  assert.equal(binding.external, true);
  assert.equal((await f.service.attachWorkspace(request)).id, binding.id);
  const chatBinding = await f.service.prepare({
    workspacePath: f.repo,
    taskId: "external-chat",
    requestId: "reuse-external",
    parentBinding: { bindingId: binding.id },
  });
  assert.equal(chatBinding.id, binding.id);
  assert.equal(chatBinding.branch, "external");
  assert.equal(chatBinding.checkoutPath, path);
  assert.equal((await f.service.list({ workspacePath: f.repo })).length, 1);
  await assert.rejects(f.service.attachWorkspace({ ...request, requestId: "duplicate" }));
  await assert.rejects(
    f.service.attachWorkspace({ ...request, requestId: "main", checkoutPath: f.repo }),
  );
  await assert.rejects(
    f.service.attachWorkspace({
      workspacePath: path,
      requestId: "main-from-linked",
      checkoutPath: f.repo,
    }),
    /registered linked/,
  );
  await assert.rejects(
    f.service.archive({ bindingId: binding.id, requestId: "archive" }),
    /external/i,
  );
  await assert.rejects(
    f.service.archive({
      bindingId: binding.id,
      requestId: "delete",
      discard: { branch: binding.branch, checkoutPath: path },
    }),
    /external/i,
  );
  assert.equal(await readFile(join(path, "file.txt"), "utf8"), "external dirty\n");
});

test("external attachment rejects a stale branch without claiming its checkout", async (t) => {
  const f = await fixture(t);
  const checkoutPath = join(f.root, "external-branch");
  await f.command(f.repo, "worktree", "add", "-b", "selected", checkoutPath);
  const scope = { workspacePath: f.repo };
  const request = {
    ...scope,
    requestId: "attach-selected",
    checkoutPath,
    expectedBranch: "selected",
  };
  await f.command(checkoutPath, "switch", "-c", "replacement");
  await assert.rejects(f.service.attachWorkspace(request), /branch changed/i);
  assert.deepEqual(await f.service.list(scope), []);

  await f.command(checkoutPath, "switch", "selected");
  const binding = await f.service.attachWorkspace(request);
  assert.equal(binding.branch, "selected");
  assert.equal((await f.service.attachWorkspace(request)).id, binding.id);
  await assert.rejects(
    f.service.attachWorkspace({ ...request, expectedBranch: "replacement" }),
    /request changed/i,
  );
});

test("readable checkout names keep archive, restore, discard and execution fences", async (t) => {
  const f = await fixture(t);
  const binding = await f.service.createWorkspace({
    workspacePath: f.repo,
    requestId: "named-lifecycle",
    branchName: "feature/manual",
    directoryName: "a".repeat(32),
    setupCommands: [],
  });
  await f.service.archive({ bindingId: binding.id, requestId: "archive" });
  await assert.rejects(
    f.service.assertExecutionAdmission({ workspacePath: binding.checkoutPath }),
    /fenced/,
  );
  await f.service.restore({ bindingId: binding.id, requestId: "restore" });
  await f.service.assertExecutionAdmission({ workspacePath: binding.checkoutPath });
  await f.service.archive({
    bindingId: binding.id,
    requestId: "discard",
    discard: { branch: binding.branch, checkoutPath: binding.checkoutPath },
  });
  await assert.rejects(f.service.assertFileWatchAdmission(binding.checkoutPath), /fenced/);
});

test("cleanup is previewed, scope-bound, protected and rejects stale plans", async (t) => {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo };
  await f.service.updateManagementSettings({ autoDeleteEnabled: false, retainedCount: 1 }, scope);
  const a = await f.service.createWorkspace({ ...scope, requestId: "a", setupCommands: [] });
  await f.service.createWorkspace({ ...scope, requestId: "b", setupCommands: [] });
  const plan = await f.service.previewCleanup({ scope });
  assert.deepEqual(
    plan.candidates.map((item) => item.id),
    [a.id],
  );
  assert.equal((await f.service.getBinding({ ...scope, bindingId: a.id }))?.status, "ready");
  await f.service.setProtection({ bindingId: a.id, protected: true });
  await assert.rejects(f.service.cleanup({ scope, planToken: plan.token }), /changed/i);
  assert.equal((await f.service.previewCleanup({ scope })).candidates.length, 0);
  await f.service.setProtection({ bindingId: a.id, protected: false });
  const next = await f.service.previewCleanup({ scope });
  assert.deepEqual((await f.service.cleanup({ scope, planToken: next.token })).archivedIds, [a.id]);
});

test("creation choices include remote refs and tags; file copying does not require chat history", async (t) => {
  const f = await fixture(t);
  await f.command(f.repo, "tag", "v1");
  await f.command(f.repo, "update-ref", "refs/remotes/origin/release", "HEAD");
  const options = await f.service.getCreationOptions({ workspacePath: f.repo });
  assert.ok(options.refs.some((ref) => ref.ref === "refs/tags/v1"));
  assert.ok(options.refs.some((ref) => ref.ref === "refs/remotes/origin/release"));
  await writeFile(join(f.repo, "file.txt"), "working changes\n");
  const binding = await f.service.createWorkspace({
    workspacePath: f.repo,
    requestId: "copy",
    copyWorkingChanges: true,
    setupCommands: [],
  });
  assert.equal(await readFile(join(binding.checkoutPath, "file.txt"), "utf8"), "working changes\n");
  assert.equal(binding.taskId, undefined);
});
