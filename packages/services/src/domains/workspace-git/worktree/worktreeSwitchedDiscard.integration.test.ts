import assert from "node:assert/strict";
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";

async function switched(t: Parameters<typeof fixture>[0]) {
  const f = await fixture(t);
  const binding = await f.service.prepare({ workspacePath: f.repo, taskId: "A", requestId: "A" });
  const { checkoutPath: path, branch } = binding;
  await f.command(path, "checkout", "-b", "keep");
  const request = {
    bindingId: binding.id,
    requestId: "discard",
    discard: { branch, checkoutPath: path },
  };
  return { ...f, path, branch, request };
}

test("confirmed discard removes the managed checkout and original task branch, preserving the switched branch", async (t) => {
  const f = await switched(t);
  await writeFile(join(f.path, ".gitignore"), ".lcode/\n");
  await f.command(f.path, "add", ".gitignore");
  await f.command(f.path, "commit", "-m", "work on another branch");
  const head = await f.command(f.path, "rev-parse", "HEAD");
  for (const name of ["memory", "memory-state"]) {
    const ignored = join(f.path, ".lcode", name);
    await mkdir(ignored, { recursive: true });
    await writeFile(join(ignored, "ignored"), "cache");
  }
  const info = await f.service.getBinding({ workspacePath: f.repo, taskId: "A" });
  assert.equal(info?.health?.kind, "branch-changed");
  await assert.rejects(
    f.service.archive({ ...f.request, discard: { ...f.request.discard, branch: "keep" } }),
    /confirmation/,
  );
  const service = createWorktreeService({
    ...f.options,
    git: {
      run: (params) => {
        if (params.args[0] === "worktree" && params.args[1] === "remove")
          assert.deepEqual(params.args, ["worktree", "remove", f.path]);
        return f.options.git.run(params);
      },
    },
  });
  const deleted = await service.archive(f.request);
  assert.equal(deleted.status, "deleted");
  assert.ok(deleted.deletion);
  assert.equal(Object.hasOwn(deleted.deletion, "preservedCheckout"), false);
  await assert.rejects(access(f.path), { code: "ENOENT" });
  assert.equal(await f.command(f.repo, "branch", "--list", f.branch), "");
  assert.equal(await f.command(f.repo, "rev-parse", "refs/heads/keep"), head);
  assert.equal((await f.service.archive(f.request)).status, "deleted");
});

test("detached HEAD, dirty files, Git operations and a task branch used elsewhere block discard before fencing", async (t) => {
  const f = await switched(t);
  let collected = 0;
  const service = createWorktreeService({
    ...f.options,
    collectDiscardSessions: async () => {
      collected++;
      return ["A"];
    },
    discardSessions: async () => assert.fail("unexpected session deletion"),
  });
  await f.command(f.path, "checkout", "--detach");
  await assert.rejects(service.archive(f.request), /branch has changed|detached/i);
  await f.command(f.path, "checkout", "keep");
  await f.command(f.path, "config", "status.showUntrackedFiles", "no");
  await writeFile(join(f.path, "draft"), "untracked");
  await assert.rejects(service.archive(f.request), /uncommitted/);
  await rm(join(f.path, "draft"));
  await writeFile(join(f.path, "file.txt"), "unstaged");
  await assert.rejects(service.archive(f.request), /uncommitted/);
  await f.command(f.path, "add", "file.txt");
  await assert.rejects(service.archive(f.request), /uncommitted/);
  await f.command(f.path, "restore", "--staged", "--worktree", "file.txt");
  const lock = join(await f.command(f.path, "rev-parse", "--absolute-git-dir"), "index.lock");
  await writeFile(lock, "");
  await assert.rejects(service.archive(f.request), /operation is already in progress/);
  await rm(lock);
  await f.command(f.repo, "worktree", "add", join(f.root, "occupied"), f.branch);
  await assert.rejects(service.archive(f.request), /checked out/);
  assert.equal(collected, 0);
  await access(f.path);
  assert.equal(await f.command(join(f.root, "occupied"), "branch", "--show-current"), f.branch);
});

test("a locked or bisecting switched checkout is rejected before collecting sessions", async (t) => {
  const f = await switched(t);
  const service = createWorktreeService({
    ...f.options,
    collectDiscardSessions: async () => assert.fail("checkout is still in use"),
    discardSessions: async () => assert.fail("must preserve chat history"),
  });
  await f.command(f.repo, "worktree", "lock", f.path);
  await assert.rejects(service.archive(f.request), /in progress: locked/);
  await f.command(f.repo, "worktree", "unlock", f.path);
  await f.command(f.path, "bisect", "start", "--no-checkout");
  await assert.rejects(service.archive(f.request), /in progress: BISECT_START/);
  await f.command(f.path, "bisect", "reset");
  const gitDir = await f.command(f.path, "rev-parse", "--absolute-git-dir");
  await mkdir(join(gitDir, "sequencer"));
  await assert.rejects(service.archive(f.request), /in progress: sequencer/);
  assert.equal(
    (await service.getBinding({ workspacePath: f.repo, taskId: "A" }))?.health?.kind,
    "branch-changed",
  );
});

test("writer checks freeze the switched branch across restart and reject new work just before removal", async (t) => {
  const f = await switched(t);
  const switchedAgain = createWorktreeService({
    ...f.options,
    fault: async (point) => {
      if (point === "discard.after-stop") await f.command(f.path, "checkout", "-b", "changed");
    },
    collectDiscardSessions: async () => ["A"],
    discardSessions: async () => assert.fail("writer must recheck before purging sessions"),
  });
  await assert.rejects(switchedAgain.archive(f.request), /branch has changed/);
  assert.equal(await f.command(f.path, "branch", "--show-current"), "changed");
  await assert.rejects(f.service.archive(f.request), /branch has changed/);
  await f.command(f.path, "checkout", "keep");
  const newWork = createWorktreeService({
    ...f.options,
    fault: async (point) => {
      if (point === "discard.after-sessions") await writeFile(join(f.path, "draft"), "new");
    },
  });
  await assert.rejects(newWork.archive(f.request), /uncommitted/);
  assert.equal(await readFile(join(f.path, "draft"), "utf8"), "new");
  await f.command(f.path, "add", "draft");
  await f.command(f.path, "commit", "-m", "new tip");
  await assert.rejects(f.service.archive(f.request), /branch has changed/);
  await access(f.path);
});

test("a retry after removal keeps the switched branch and refuses a new unregistered directory", async (t) => {
  const f = await switched(t);
  const head = await f.command(f.path, "rev-parse", "HEAD");
  const interrupted = createWorktreeService({
    ...f.options,
    fault: async (point) => {
      if (point === "discard.after-remove") throw new Error("lost response");
    },
  });
  await assert.rejects(interrupted.archive(f.request), /lost response/);
  const pending = await f.service.getBinding({ workspacePath: f.repo, taskId: "A" });
  assert.deepEqual(pending?.deletion?.preservedCheckout, { branch: "keep", head });
  await mkdir(f.path);
  await writeFile(join(f.path, "draft"), "replacement");
  await assert.rejects(f.service.archive(f.request), /registration|ownership/);
  assert.equal(await readFile(join(f.path, "draft"), "utf8"), "replacement");
  await rm(join(f.path, "draft"));
  await rm(f.path, { recursive: true });
  assert.equal((await f.service.archive(f.request)).status, "deleted");
  assert.equal(await f.command(f.repo, "branch", "--list", f.branch), "");
  assert.equal(await f.command(f.repo, "branch", "--list", "keep"), "keep");
});

test("a discard that started on the task branch cannot adopt a switched checkout during removal or retry", async (t) => {
  const f = await switched(t);
  await f.command(f.path, "checkout", f.branch);
  const service = createWorktreeService({
    ...f.options,
    fault: async (point) => {
      if (point === "discard.after-sessions") await f.command(f.path, "checkout", "keep");
    },
  });
  await assert.rejects(service.archive(f.request), /branch has changed/);
  await assert.rejects(f.service.archive(f.request), /branch has changed/);
  assert.equal(await f.command(f.path, "branch", "--show-current"), "keep");
});

test("retention, ordinary archive and execution-set deletion still require the original branch", async (t) => {
  const f = await switched(t);
  await f.service.updateManagementSettings({ autoDeleteEnabled: true, retainedCount: 1 });
  await f.service.createWorkspace({ workspacePath: f.repo, requestId: "new", setupCommands: [] });
  const cleanup = await f.service.cleanup();
  assert.deepEqual(cleanup.archivedIds, []);
  assert.equal(cleanup.skipped[0]?.bindingId, f.request.bindingId);
  assert.match(cleanup.skipped[0]?.reason ?? "", /branch has changed/);
  await assert.rejects(
    f.service.archive({ bindingId: f.request.bindingId, requestId: "archive" }),
    /branch has changed/,
  );
  await access(f.path);
  const owner = { kind: "executionSet" as const, executionSetId: "set", repositoryId: "repo" };
  const member = await f.service.prepareOwnedBinding({
    workspacePath: f.repo,
    requestId: "member",
    ownerRef: owner,
    setupCommands: [],
  });
  await f.service.detachBindingConsumer({
    bindingId: member.id,
    owner,
    operationId: "stop",
    stopReceipt: { stopped: true, operationId: "stop" },
  });
  await f.command(member.checkoutPath, "checkout", "-b", "other");
  await assert.rejects(
    f.service.archive({
      bindingId: member.id,
      requestId: "remove-member",
      discard: { branch: member.branch, checkoutPath: member.checkoutPath },
    }),
    /branch has changed/,
  );
  await access(member.checkoutPath);
});

test("a registered path replaced with a different repository never qualifies for switched discard", async (t) => {
  const f = await switched(t);
  await rename(f.path, join(f.root, "saved"));
  await f.command(f.root, "init", "--initial-branch=keep", f.path);
  await f.command(
    f.path,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "other repository",
  );
  await assert.rejects(f.service.archive(f.request), /ownership/);
  await access(join(f.path, ".git"));
});
