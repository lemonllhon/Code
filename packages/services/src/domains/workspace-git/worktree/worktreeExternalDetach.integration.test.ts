import assert from "node:assert/strict";
import { access, mkdir, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeStore } from "./adapters/store.js";
import { createWorktreeService } from "./node.js";
import { fixture } from "./testFixture.js";

async function attached(t: Parameters<typeof fixture>[0], workspaceIdentity?: string) {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo, workspaceIdentity };
  const checkoutPath = join(f.root, "external");
  const moved = join(f.root, "moved");
  await f.command(f.repo, "worktree", "add", "-b", "external", checkoutPath);
  const attach = { ...scope, requestId: "attach", checkoutPath, expectedBranch: "external" };
  const binding = await f.service.attachWorkspace(attach);
  const detach = { ...scope, bindingId: binding.id, checkoutPath, branch: binding.branch };
  return { ...f, scope, attach, detach, checkoutPath, moved };
}

test("concurrent removal preserves Git, chat aliases and request tombstones across restart and reattachment", async (t) => {
  const f = await attached(t);
  const chat = {
    ...f.scope,
    taskId: "old-chat",
    requestId: "reuse",
    parentBinding: { bindingId: f.detach.bindingId },
  };
  await f.service.prepare(chat);
  await writeFile(join(f.checkoutPath, "file.txt"), "external changes\n");
  await rename(f.checkoutPath, f.moved);
  const [missing] = await f.service.list(f.scope);
  assert.equal(missing?.status, "missing");
  assert.equal(missing?.health?.kind, "missing");
  const before = await f.command(f.repo, "worktree", "list", "--porcelain");
  const head = await f.command(f.repo, "rev-parse", "refs/heads/external");
  const unexpected = async () =>
    assert.fail("detaching an external record must not purge resources");
  const service = createWorktreeService({
    ...f.options,
    collectDiscardSessions: unexpected,
    discardSessions: unexpected,
    removeDirectory: unexpected,
  });
  const [first, second] = await Promise.all([
    service.detachMissingWorkspace(f.detach),
    service.detachMissingWorkspace(f.detach),
  ]);
  assert.equal(first.status, "deleted");
  assert.equal(first.id, f.detach.bindingId);
  assert.equal(first.external, true);
  assert.equal(first.deletion, undefined);
  assert.equal(second.id, first.id);
  assert.equal(second.status, "deleted");
  assert.equal(second.updatedAt, first.updatedAt);
  assert.deepEqual(await service.list(f.scope), []);
  const execution = { workspacePath: f.checkoutPath };
  assert.equal(await service.getExecutionBinding(execution), null);
  await assert.rejects(access(f.checkoutPath), { code: "ENOENT" });
  assert.equal(await f.command(f.repo, "worktree", "list", "--porcelain"), before);
  assert.equal(await f.command(f.repo, "rev-parse", "refs/heads/external"), head);

  await rename(f.moved, f.checkoutPath);
  const restarted = createWorktreeService(f.options);
  assert.equal(await restarted.getExecutionBinding(execution), null);
  await restarted.assertExecutionAdmission(execution);
  await restarted.assertFileWatchAdmission(f.checkoutPath);
  await assert.rejects(restarted.attachWorkspace(f.attach));
  const current = await restarted.attachWorkspace({ ...f.attach, requestId: "reattach" });
  assert.notEqual(current.id, first.id);
  assert.equal(current.status, "ready");
  const retry = await restarted.detachMissingWorkspace(f.detach);
  assert.equal(retry.id, first.id);
  assert.equal(retry.status, "deleted");
  assert.equal(retry.updatedAt, first.updatedAt);
  const afterReattach = createWorktreeService(f.options);
  assert.equal((await afterReattach.getExecutionBinding(execution))?.id, current.id);
  await afterReattach.assertExecutionAdmission(execution);
  await afterReattach.assertFileWatchAdmission(f.checkoutPath);
  await assert.rejects(restarted.attachWorkspace(f.attach));
  await assert.rejects(restarted.prepare(chat));
  await assert.rejects(
    restarted.prepare({ ...chat, requestId: "transfer", parentBinding: { bindingId: current.id } }),
  );
  for (const key of [
    { bindingId: first.id },
    { taskId: chat.taskId },
    { requestId: chat.requestId },
    { requestId: f.attach.requestId },
  ]) {
    const original = await restarted.getBinding({ ...f.scope, ...key });
    assert.equal(original?.id, first.id);
    assert.equal(original?.status, "deleted");
  }
  assert.deepEqual(
    (await restarted.list(f.scope)).map((binding) => binding.id),
    [current.id],
  );
  assert.equal(await readFile(join(f.checkoutPath, "file.txt"), "utf8"), "external changes\n");
});

test("missing external record requires the original workspace path, identity, directory and branch", async (t) => {
  const f = await attached(t, "fixture-project");
  await f.command(f.repo, "worktree", "remove", f.checkoutPath);
  const invalid = [
    { workspaceIdentity: "other-project" },
    { workspaceIdentity: undefined },
    { workspacePath: f.root },
    { workspacePath: f.checkoutPath },
    { checkoutPath: f.repo },
    { checkoutPath: join(f.root, "another-missing-directory") },
    { branch: "main" },
  ];
  for (const patch of invalid)
    await assert.rejects(f.service.detachMissingWorkspace({ ...f.detach, ...patch }));
  assert.equal((await f.service.list(f.scope))[0]?.health?.kind, "missing");
  assert.equal((await f.service.detachMissingWorkspace(f.detach)).status, "deleted");
  assert.equal(await f.command(f.repo, "branch", "--list", "external"), "external");
  await assert.rejects(
    f.service.detachMissingWorkspace({ ...f.detach, workspaceIdentity: "other-project" }),
  );
});

test("external worktrees with another owner, a consumer or pending work cannot be detached", async (t) => {
  const f = await attached(t);
  const store = createWorktreeStore(f.options.dataDir);
  const record = await store.readBinding(f.detach.bindingId);
  assert.ok(record);
  await rename(f.checkoutPath, f.moved);
  const owner = { kind: "executionSet" as const, executionSetId: "set", repositoryId: "member" };
  for (const binding of [
    { ...record, ownerRef: owner },
    { ...record, consumers: [{ owner, operationId: "using" }] },
    { ...record, status: "archiving" as const, archiveOperation: { requestId: "pending" } },
  ]) {
    await store.saveBinding(binding);
    await assert.rejects(f.service.detachMissingWorkspace(f.detach));
    assert.deepEqual(await store.readBinding(binding.id), binding);
  }
});

test("stale confirmations reject restored, switched, replaced and dangling linked directories", async (t) => {
  const f = await attached(t);
  await rename(f.checkoutPath, f.moved);
  assert.equal((await f.service.list(f.scope))[0]?.health?.kind, "missing");
  await rename(f.moved, f.checkoutPath);
  await assert.rejects(f.service.detachMissingWorkspace(f.detach));
  await f.command(f.checkoutPath, "checkout", "-b", "switched");
  assert.equal((await f.service.list(f.scope))[0]?.health?.kind, "branch-changed");
  await assert.rejects(f.service.detachMissingWorkspace(f.detach));
  await rename(f.checkoutPath, f.moved);
  const other = join(f.root, "other");
  await mkdir(other);
  await symlink(other, f.checkoutPath, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(f.service.detachMissingWorkspace(f.detach));
  await rename(other, join(f.root, "unlinked"));
  await assert.rejects(f.service.detachMissingWorkspace(f.detach));
  await unlink(f.checkoutPath);
  await mkdir(f.checkoutPath);
  await writeFile(join(f.checkoutPath, "keep"), "replacement");
  await assert.rejects(f.service.detachMissingWorkspace(f.detach));
  assert.equal(await readFile(join(f.checkoutPath, "keep"), "utf8"), "replacement");
  assert.equal((await f.service.list(f.scope))[0]?.id, f.detach.bindingId);
});

test("the main checkout and missing managed worktrees cannot use external record removal", async (t) => {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo };
  await assert.rejects(
    f.service.attachWorkspace({ ...scope, requestId: "main", checkoutPath: f.repo }),
  );
  const managed = await f.service.createWorkspace({
    ...scope,
    requestId: "owned",
    setupCommands: [],
  });
  const { checkoutPath, branch, id: bindingId } = managed;
  await f.command(f.repo, "worktree", "remove", checkoutPath);
  assert.equal((await f.service.list(scope))[0]?.health?.kind, "missing");
  await assert.rejects(
    f.service.detachMissingWorkspace({ ...scope, bindingId, checkoutPath: f.repo, branch: "main" }),
  );
  await assert.rejects(
    f.service.detachMissingWorkspace({ ...scope, bindingId, checkoutPath, branch }),
  );
  assert.equal((await f.service.list(scope))[0]?.id, bindingId);
  const deleted = await f.service.archive({
    bindingId,
    requestId: "discard",
    discard: { checkoutPath, branch },
  });
  assert.equal(deleted.status, "deleted");
  const restarted = createWorktreeService(f.options);
  assert.equal(
    (await restarted.getExecutionBinding({ workspacePath: checkoutPath }))?.id,
    bindingId,
  );
  await assert.rejects(
    restarted.assertExecutionAdmission({ workspacePath: checkoutPath }),
    /fenced/,
  );
  await assert.rejects(restarted.assertFileWatchAdmission(checkoutPath), /fenced/);
  assert.equal(await f.command(f.repo, "branch", "--list", branch), "");
  assert.equal(await f.command(f.repo, "branch", "--show-current"), "main");
});
