import assert from "node:assert/strict";
import { access, mkdir, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createWorktreeStore } from "./adapters/store.js";
import {
  createCheckoutCoordinator,
  createWorktreeService,
  type WorktreeServiceOptions,
} from "./node.js";
import { fixture } from "./testFixture.js";

const emptyHistory = {
  collectDiscardSessions: async () => [],
  discardSessions: async () => undefined,
};

async function attached(t: Parameters<typeof fixture>[0], workspaceIdentity?: string) {
  const f = await fixture(t);
  const scope = { workspacePath: f.repo, workspaceIdentity };
  const checkoutPath = join(f.root, "external");
  const moved = join(f.root, "moved");
  await f.command(f.repo, "worktree", "add", "-b", "external", checkoutPath);
  const attach = { ...scope, requestId: "attach", checkoutPath, expectedBranch: "external" };
  const binding = await f.service.attachWorkspace(attach);
  const detach = {
    ...scope,
    bindingId: binding.id,
    checkoutPath,
    branch: binding.branch,
    deleteHistory: true as const,
  };
  const service = createWorktreeService({ ...f.options, ...emptyHistory });
  return { ...f, service, scope, attach, detach, checkoutPath, moved };
}

test("concurrent removal purges only the confirmed history once and preserves Git and replay tombstones", async (t) => {
  const f = await attached(t);
  const chat = {
    ...f.scope,
    taskId: "old-chat",
    requestId: "reuse",
    parentBinding: { bindingId: f.detach.bindingId },
  };
  await f.service.prepare(chat);
  for (const [taskId, parentTaskId] of [
    ["fork", chat.taskId],
    ["nested", "fork"],
  ] as const) {
    await f.service.prepare({
      ...f.scope,
      requestId: taskId,
      taskId,
      parentBinding: { ...chat.parentBinding, parentTaskId },
    });
  }
  await writeFile(join(f.checkoutPath, "file.txt"), "external changes\n");
  await rename(f.checkoutPath, f.moved);
  const [missing] = await f.service.list(f.scope);
  assert.equal(missing?.status, "missing");
  assert.equal(missing?.health?.kind, "missing");
  const before = await f.command(f.repo, "worktree", "list", "--porcelain");
  const head = await f.command(f.repo, "rev-parse", "refs/heads/external");
  const store = createWorktreeStore(f.options.dataDir);
  const coordinator = createCheckoutCoordinator(f.options);
  const roots = [chat.taskId, "fork", "nested"].sort();
  const history = [...roots, "hidden"].sort();
  const calls: string[] = [];
  let activeWriter: string | undefined;
  const service = createWorktreeService({
    ...f.options,
    coordinator: {
      ...coordinator,
      async acquire(params) {
        assert.notEqual(params.mode, "shared");
        assert.equal(params.workspacePath, f.checkoutPath);
        assert.ok(params.missingRepository?.commonDirectory);
        const lease = await coordinator.acquire(params);
        activeWriter = lease.token;
        return lease;
      },
      async release(params) {
        await coordinator.release(params);
        activeWriter = undefined;
      },
    },
    collectDiscardSessions: async (binding) => {
      calls.push("collect");
      assert.equal(binding.id, f.detach.bindingId);
      const saved = await store.readBinding(binding.id);
      assert.equal(saved?.status, "deleting");
      assert.equal(saved?.deletion?.requestId, "detach:" + binding.id);
      assert.equal(activeWriter, undefined);
      assert.deepEqual(binding.deletion?.sessionIds?.slice().sort(), roots);
      // 根会话的 SQL 记录已移除，后代仍可经已验证的别名定位。
      return ["nested", "hidden"];
    },
    discardSessions: async (binding, ids, writer) => {
      calls.push("purge");
      assert.equal(binding.id, f.detach.bindingId);
      assert.ok(activeWriter);
      assert.equal(writer.token, activeWriter);
      const saved = await store.readBinding(binding.id);
      assert.equal(saved?.status, "deleting");
      assert.deepEqual(saved?.deletion?.sessionIds, ids);
      assert.deepEqual(ids.slice().sort(), history);
    },
    removeDirectory: async () => assert.fail("must not remove external files"),
  });
  const [first, second] = await Promise.all([
    service.detachMissingWorkspace(f.detach),
    service.detachMissingWorkspace(f.detach),
  ]);
  assert.equal(first.status, "deleted");
  assert.equal(first.id, f.detach.bindingId);
  assert.equal(first.external, true);
  assert.deepEqual(calls, ["collect", "purge"]);
  assert.equal(activeWriter, undefined);
  assert.deepEqual(first.deletion?.sessionIds?.slice().sort(), history);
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
  const restarted = createWorktreeService({ ...f.options, ...emptyHistory });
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

test("legacy confirmation and hosts missing either cleanup port cannot start deleting history", async (t) => {
  const f = await attached(t);
  await rename(f.checkoutPath, f.moved);
  const { deleteHistory: _confirmation, ...legacy } = f.detach;
  // 旧客户端明确承诺保留历史聊天，必须在运行时拒绝其缺少删除确认的请求。
  await assert.rejects(f.service.detachMissingWorkspace(legacy as typeof f.detach));
  await assert.rejects(
    f.service.detachMissingWorkspace({ ...legacy, deleteHistory: false } as never),
  );
  for (const ports of [
    {},
    { collectDiscardSessions: emptyHistory.collectDiscardSessions },
    { discardSessions: emptyHistory.discardSessions },
  ]) {
    const service = createWorktreeService({ ...f.options, ...ports });
    await assert.rejects(service.detachMissingWorkspace(f.detach));
    const [unchanged] = await service.list(f.scope);
    assert.equal(unchanged?.health?.kind, "missing");
    assert.equal(unchanged?.deletion, undefined);
  }
});

test("a pre-confirmation tombstone never triggers retroactive chat cleanup", async (t) => {
  const f = await attached(t);
  const store = createWorktreeStore(f.options.dataDir);
  const binding = await store.readBinding(f.detach.bindingId);
  assert.ok(binding);
  await rename(f.checkoutPath, f.moved);
  await store.saveBinding({ ...binding, status: "deleted" });
  const collectDiscardSessions = t.mock.fn(emptyHistory.collectDiscardSessions);
  const discardSessions = t.mock.fn(emptyHistory.discardSessions);
  const restarted = createWorktreeService({
    ...f.options,
    collectDiscardSessions,
    discardSessions,
  });
  assert.deepEqual(await restarted.list(f.scope), []);
  await assert.rejects(restarted.detachMissingWorkspace(f.detach));
  assert.equal(collectDiscardSessions.mock.callCount(), 0);
  assert.equal(discardSessions.mock.callCount(), 0);
  assert.equal((await store.readBinding(binding.id))?.deletion, undefined);
});

test("failed cleanup resumes only the journaled binding, retaining prior IDs after rows disappear", async (t) => {
  const f = await attached(t, "fixture-owner");
  const store = createWorktreeStore(f.options.dataDir);
  const other = await f.service.prepare({ ...f.scope, taskId: "unrelated", requestId: "other" });
  await f.service.prepare({
    ...f.scope,
    taskId: "chat",
    requestId: "alias",
    parentBinding: { bindingId: f.detach.bindingId },
  });
  const [alias] = await store.listAliases();
  assert.ok(alias);
  for (const [field, value] of [
    ["bindingId", other.id],
    ["originalKey", "other-project"],
    ["executionKey", "other-host"],
  ] as const) {
    await store.saveAlias({ ...alias, id: store.key(field), taskId: field, [field]: value });
  }
  await rename(f.checkoutPath, f.moved);
  const original = ["hidden", "chat"];
  const expanded = [...original, "nested"];
  let attempts = 0;
  let collections = 0;
  const options: WorktreeServiceOptions = {
    ...f.options,
    collectDiscardSessions: async (binding) => {
      assert.equal(binding.id, f.detach.bindingId);
      assert.equal(binding.originalWorkspaceIdentity, f.scope.workspaceIdentity);
      assert.equal(binding.checkoutPath, f.checkoutPath);
      assert.equal(binding.deletion?.requestId, "detach:" + binding.id);
      if (++collections === 1) {
        assert.deepEqual(binding.deletion?.sessionIds, ["chat"]);
        return ["hidden"];
      }
      assert.deepEqual(binding.deletion?.sessionIds, collections === 2 ? original : expanded);
      return collections === 2 ? ["hidden", "nested"] : [];
    },
    discardSessions: async (binding, ids) => {
      assert.equal(binding.id, f.detach.bindingId);
      assert.deepEqual(ids, attempts === 0 ? original : expanded);
      assert.deepEqual((await store.readBinding(binding.id))?.deletion?.sessionIds, ids);
      if (++attempts < 3) throw new Error("diagnostic cleanup failed after SQL purge");
    },
  };
  for (const ids of [original, expanded]) {
    const service = createWorktreeService(options);
    await assert.rejects(service.detachMissingWorkspace(f.detach), /diagnostic cleanup failed/);
    const unavailable = createWorktreeService({
      ...options,
      collectDiscardSessions: async () => {
        throw new Error("resident still closing");
      },
    });
    await assert.rejects(unavailable.detachMissingWorkspace(f.detach), /resident still closing/);
    const pending = await store.readBinding(f.detach.bindingId);
    assert.equal(pending?.status, "deleting");
    assert.deepEqual(pending?.deletion?.sessionIds, ids);
    const execution = { ...f.scope, workspacePath: f.checkoutPath };
    await assert.rejects(service.assertExecutionAdmission(execution), /fenced/);
    await service.assertExecutionAdmission({ ...execution, workspaceIdentity: "unrelated-host" });
    await assert.rejects(service.detachMissingWorkspace({ ...f.detach, branch: other.branch }));
  }
  const restarted = createWorktreeService(options);
  const done = await restarted.detachMissingWorkspace(f.detach);
  assert.equal(done.status, "deleted");
  assert.deepEqual(done.deletion?.sessionIds, expanded);
  await restarted.detachMissingWorkspace(f.detach);
  assert.equal(attempts, 3);
  assert.equal(collections, 3);
  const unaffected = await restarted.getBinding({ ...f.scope, taskId: "unrelated" });
  assert.equal(unaffected?.id, other.id);
  assert.equal(unaffected?.status, "ready");
  await access(join(other.checkoutPath, "file.txt"));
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
  const service = createWorktreeService({ ...f.options, ...emptyHistory });
  const scope = { workspacePath: f.repo };
  await assert.rejects(
    f.service.attachWorkspace({ ...scope, requestId: "main", checkoutPath: f.repo }),
  );
  const managed = await service.createWorkspace({
    ...scope,
    requestId: "owned",
    setupCommands: [],
  });
  const { checkoutPath, branch, id: bindingId } = managed;
  await f.command(f.repo, "worktree", "remove", checkoutPath);
  assert.equal((await f.service.list(scope))[0]?.health?.kind, "missing");
  const request = { ...scope, bindingId, checkoutPath, branch, deleteHistory: true as const };
  await assert.rejects(
    service.detachMissingWorkspace({ ...request, checkoutPath: f.repo, branch: "main" }),
  );
  await assert.rejects(service.detachMissingWorkspace(request));
  assert.equal((await f.service.list(scope))[0]?.id, bindingId);
  const deleted = await f.service.archive({
    bindingId,
    requestId: "discard",
    discard: { checkoutPath, branch },
  });
  assert.equal(deleted.status, "deleted");
  const restarted = createWorktreeService(f.options);
  const execution = { workspacePath: checkoutPath };
  assert.equal((await restarted.getExecutionBinding(execution))?.id, bindingId);
  await assert.rejects(restarted.assertExecutionAdmission(execution), /fenced/);
  await assert.rejects(restarted.assertFileWatchAdmission(checkoutPath), /fenced/);
  assert.equal(await f.command(f.repo, "branch", "--list", branch), "");
  assert.equal(await f.command(f.repo, "branch", "--show-current"), "main");
});
