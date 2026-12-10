import assert from "node:assert/strict";
import { access, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { executionSetRepositoryPlans } from "@lcode/shared";
import { createProjectExecutionSetService } from "./node.js";
import { createExecutionSetStore } from "./adapters/store.js";
import { setupProjectSync as setup } from "./adapters/projectSyncFixture.js";

test("cold authorization can read binding proofs before reconciling an invalid removed member", async (t) => {
  const f = await setup(t);
  const [left, right] = f.repositories;
  const original = await f.owner.resolveContext(f.target);
  const store = createExecutionSetStore(f.options.dataDir);
  const written = (await store.read(f.set.id))!;
  await store.write({
    ...written,
    projectContext: {
      ...written.projectContext,
      members: written.projectContext.members.map((member) =>
        member.sourcePath === right ? { ...member, sourcePath: join(f.root, "stale") } : member,
      ),
    },
  });
  const owner = createProjectExecutionSetService(f.options);
  await assert.rejects(owner.resolveContext(f.target), /member moved outside/);
  const proof = await owner.resolveContext({ ...f.target, metadataOnly: true });
  assert.deepEqual(proof.reference, original.reference);
  assert.deepEqual(
    proof.context.members.map((member) => member.sourcePath),
    [left],
  );
  await owner.attachSession({
    ...f.target,
    operationId: "cold",
    projectContext: f.context([left!], 2),
  });
  assert.deepEqual(
    (await owner.resolveContext(f.target)).context.members.map((m) => m.sourcePath),
    [left],
  );
});

test("deleted worktrees fail while selected, then retire without checking deleted sources or losing edits", async (t) => {
  const f = await setup(t);
  const frozen = await f.owner.resolveContext(f.target);
  const kept = frozen.context.members.find((m) => m.sourcePath === f.repositories[0])!;
  const removed = frozen.context.members.find((m) => m.sourcePath === f.repositories[1])!;
  await writeFile(join(kept.workspacePath, "keep.txt"), "user edit");
  // 真实删除只针对本夹具 mkdtemp 内已解析的仓库，模拟文件管理器删除整库（含 checkout）。
  assert.ok(f.repositories[1]!.startsWith(f.root));
  await rm(f.repositories[1]!, { recursive: true, force: true });
  await assert.rejects(f.owner.resolveContext(f.target), /missing/);
  await assert.rejects(
    access(f.repositories[1]!),
    /ENOENT/,
    "health reads never recreate a deleted source",
  );
  assert.equal(
    (await f.owner.getSessionPreviewScope!({ ...f.target, reference: frozen.reference })).status,
    "unavailable",
  );
  const latest = f.context([f.repositories[0]!], 2);
  const [a, b] = await Promise.all([
    f.owner.synchronizeProject({ ...f.target, projectContext: latest }),
    createProjectExecutionSetService(f.options).synchronizeProject({
      ...f.target,
      projectContext: latest,
    }),
  ]);
  assert.equal(executionSetRepositoryPlans(a).length, 1);
  assert.equal(executionSetRepositoryPlans(b).length, 1);
  assert.ok(a.repositories.some((repo) => repo.bindingId === removed.bindingId));
  const current = await f.owner.resolveContext(f.target);
  assert.deepEqual(
    current.context.members.map((m) => m.sourcePath),
    [f.repositories[0]],
  );
  assert.equal(current.reference.bindings.length, 2, "historical binding proofs remain available");
  const preview = await f.owner.getSessionPreviewScope!({
    ...f.target,
    reference: frozen.reference,
  });
  assert.equal(preview.status, "ready");
  if (preview.status === "ready") {
    assert.deepEqual(
      preview.members.filter((m) => m.active).map((m) => m.workspacePath),
      [kept.workspacePath],
    );
    assert.ok(preview.members.some((m) => !m.active && m.workspacePath === removed.workspacePath));
  }
  const unattached = await f.owner.getSessionPreviewScope!({
    ...f.target,
    sessionId: "other",
    reference: frozen.reference,
  });
  assert.equal(unattached.status, "unattached");
  const wrongReference = { ...frozen.reference, projectId: "other" };
  assert.equal(
    (await f.owner.getSessionPreviewScope!({ ...f.target, reference: wrongReference })).status,
    "referenceMismatch",
  );
  assert.equal(await readFile(join(kept.workspacePath, "keep.txt"), "utf8"), "user edit");
  const acquired: string[] = [];
  const permits = {
    acquireCheckout: async (scope: { workspacePath: string }) => {
      acquired.push(scope.workspacePath);
      return { token: "permit", ownerId: "input", workspacePath: scope.workspacePath };
    },
    releaseCheckout: async () => {},
  };
  await f.owner.acquireExecution(
    { ...f.target, ownerId: "input", projectContext: current.context },
    permits,
  );
  assert.deepEqual(acquired, [kept.workspacePath]);
  await assert.rejects(
    f.owner.acquireExecution(
      { ...f.target, ownerId: "old-input", projectContext: frozen.context },
      permits,
    ),
    /missing/,
  );
  await assert.rejects(
    f.owner.acquireExecution(
      {
        ...f.target,
        ownerId: "forged",
        projectContext: {
          ...current.context,
          members: [{ ...kept, workspacePath: f.repositories[0]! }],
        },
      },
      permits,
    ),
    /scope|mapping|binding/i,
  );
  assert.equal(frozen.context.members.length, 2, "accepted snapshots never change");
  await f.owner.attachSession({
    ...f.target,
    sessionId: "new-after-removal",
    operationId: "new-after-removal",
    projectContext: latest,
  });
  assert.equal(
    (await f.owner.resolveContext({ ...f.target, sessionId: "new-after-removal" })).context.members
      .length,
    1,
  );
  const archived = await f.owner.archive({ ...f.scope, operationId: "archive-after-removal" });
  assert.equal(archived.status, "archived", archived.error);
  const restored = await f.owner.restore({ ...f.scope, operationId: "restore-after-removal" });
  assert.equal(restored.status, "ready", restored.error);
  await f.owner.resolveContext({ ...f.target, metadataOnly: true });
  await assert.rejects(
    f.owner.acquireExecution({ ...f.target, ownerId: "not-reattached" }, permits),
    /not attached/,
  );
  await f.owner.attachSession({
    ...f.target,
    operationId: "cold-after-restore",
    projectContext: latest,
  });
  assert.equal((await f.owner.resolveContext(f.target)).context.members.length, 1);
  assert.equal(await readFile(join(kept.workspacePath, "keep.txt"), "utf8"), "user edit");
});

test("removing a missing primary selects the remaining checkout and keeps the original set identity", async (t) => {
  const f = await setup(t);
  const before = await f.owner.resolveContext(f.target);
  const primary = before.context.members.find(
    (member) => member.sourcePath === f.origin.workspacePath,
  )!;
  assert.ok(primary.workspacePath.startsWith(f.root));
  await rm(primary.workspacePath, { recursive: true, force: true });
  const latest = {
    ...f.context(),
    revision: 2,
    members: f.context().members.filter((member) => member.sourcePath !== f.origin.workspacePath),
  };
  await f.owner.attachSession({
    ...f.target,
    sessionId: "cold-primary-removed",
    operationId: "cold-primary-removed",
    projectContext: latest,
  });
  const after = await f.owner.resolveContext({ ...f.target, sessionId: "cold-primary-removed" });
  assert.deepEqual(after.reference.origin, f.origin);
  assert.equal(after.context.members.length, 1);
  assert.equal(
    after.context.execution.workspacePath,
    before.context.members.find((member) => member.sourcePath !== f.origin.workspacePath)!
      .workspacePath,
  );
  assert.equal(after.reference.bindings.length, 2);
});

test("deleting only a checkout blocks until that member is removed, including cold attachment", async (t) => {
  const f = await setup(t);
  const before = await f.owner.resolveContext(f.target);
  const removed = before.context.members.find((m) => m.sourcePath === f.repositories[1])!;
  assert.ok(removed.workspacePath.startsWith(f.root));
  await rm(removed.workspacePath, { recursive: true, force: true });
  await assert.rejects(f.owner.resolveContext(f.target), /restore.*remove/);
  await assert.rejects(
    f.owner.synchronizeProject({ ...f.target, projectContext: { ...f.context(), revision: 2 } }),
    (error: Error) =>
      error.message.includes(removed.sourcePath) &&
      error.message.includes(removed.workspacePath) &&
      /restore.*remove/.test(error.message),
  );
  const latest = f.context([f.repositories[0]!], 3);
  await f.owner.attachSession({
    ...f.target,
    sessionId: "cold",
    operationId: "cold",
    projectContext: latest,
  });
  assert.equal(
    (await f.owner.resolveContext({ ...f.target, sessionId: "cold" })).context.members.length,
    1,
  );
  await access(join(f.repositories[1]!, ".git"));
  await assert.rejects(access(removed.workspacePath), /ENOENT/);
  await assert.rejects(
    f.owner.synchronizeProject({ ...f.target, projectContext: f.context(f.repositories, 4) }),
    /missing/,
  );
});
