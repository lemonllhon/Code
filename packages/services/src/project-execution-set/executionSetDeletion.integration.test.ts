import assert from "node:assert/strict";
import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { executionSetFixture } from "./adapters/testFixture.js";
import { createExecutionSetStore } from "./adapters/store.js";
import {
  createProjectExecutionSetService,
  createPublicProjectExecutionSetService,
} from "./node.js";

for (const archived of [false, true])
  test(`permanent workset deletion reconciles ${archived ? "archived snapshots" : "missing checkouts and dirty files"}`, async (t) => {
    const f = await executionSetFixture(t);
    const origin = { workspacePath: f.repositories[0]! };
    const input = {
      operationId: "create",
      name: "Delete fixture",
      projectContext: projectContextForDefinition(
        {
          id: "suite",
          name: "Suite",
          primaryFolderPath: origin.workspacePath,
          sourceFolderPaths: f.repositories,
        },
        origin,
      ),
    };
    const deleted: string[] = [];
    const options = {
      dataDir: join(f.root, "sets"),
      worktrees: f.worktrees,
      stopSessions: async (snapshot: { sessions: { sessionId: string }[] }) => ({
        stopped: true as const,
        sessionIds: snapshot.sessions.map((s) => s.sessionId),
      }),
      deleteSessions: async () => {
        deleted.push("chat");
      },
    };
    const owner = createProjectExecutionSetService(options);
    const set = await owner.prepare(input);
    assert.equal(set.status, "ready", set.error);
    const target = { ...origin, executionSetId: set.id };
    await owner.attachSession({ ...target, sessionId: "chat", operationId: "attach" });
    const views = await owner.bindings(target);
    await writeFile(join(views[0]!.binding!.checkoutPath, "dirty.txt"), "unsaved");
    if (archived) {
      const next = await owner.archive({ ...target, operationId: "archive" });
      assert.equal(next.status, "archived", next.error);
    } else {
      await rm(views[1]!.binding!.checkoutPath, { recursive: true, force: true });
      const store = createExecutionSetStore(options.dataDir);
      const record = (await store.read(set.id))!;
      // 退休成员与丢失 binding ACK 的计划也属于生命周期资源，不能只删除当前可见成员。
      await store.write({
        ...record,
        activeMemberIds: [record.projectContext.members[0]!.memberId],
        repositories: record.repositories.map((repository, index) =>
          index ? { ...repository, bindingId: undefined } : repository,
        ),
      });
    }
    const latest = (await owner.get(target))!;
    const request = { ...target, expectedRevision: latest.revision, operationId: "delete" };
    assert.equal((await owner.capabilities()).deletion, true);
    const publicService = createPublicProjectExecutionSetService(owner);
    await publicService.delete!(request);
    await createProjectExecutionSetService(options).delete!(request);
    assert.equal(await owner.get(target), null);
    assert.deepEqual(await owner.list(origin), []);
    await assert.rejects(owner.prepare(input), /deleted/);
    assert.deepEqual(deleted, ["chat"]);
    for (const view of views) {
      await assert.rejects(access(view.binding!.checkoutPath));
      const binding = await f.worktrees.getOwnedBinding({
        workspacePath: view.binding!.repositoryRoot,
        ownerRef: view.binding!.ownerRef as never,
        metadataOnly: true,
      });
      assert.equal(binding!.status, "deleted");
      assert.equal(
        await f.command(
          view.binding!.repositoryRoot,
          "for-each-ref",
          "--format=%(refname)",
          `refs/lcode/worktree-snapshots/${view.binding!.id}`,
          `refs/lcode/worktree-indexes/${view.binding!.id}`,
        ),
        "",
      );
      assert.equal(
        await f.command(
          view.binding!.repositoryRoot,
          "for-each-ref",
          "--format=%(refname)",
          `refs/heads/${view.binding!.branch}`,
        ),
        "",
      );
      await access(join(view.binding!.repositoryRoot, "index.txt"));
    }
  });

test("deletion checks revision and scope, fences admission, and resumes the same journal after restart", async (t) => {
  const f = await executionSetFixture(t);
  const origin = { workspacePath: f.repositories[0]! };
  const input = {
    operationId: "prepare",
    name: "Retry deletion",
    projectContext: projectContextForDefinition(
      {
        id: "suite",
        name: "Suite",
        primaryFolderPath: origin.workspacePath,
        sourceFolderPaths: f.repositories,
      },
      origin,
    ),
  };
  let fail = true;
  let stopped = false;
  const calls: string[] = [];
  const worktrees = {
    ...f.worktrees,
    archive: async (request: Parameters<typeof f.worktrees.archive>[0]) => {
      calls.push(request.bindingId);
      if (fail && calls.length === 2) throw new Error("Injected second deletion failure");
      return f.worktrees.archive(request);
    },
  };
  const options = {
    dataDir: join(f.root, "sets"),
    worktrees,
    stopSessions: async () => ({ stopped: stopped as true, sessionIds: ["chat"] }),
    deleteSessions: async () => {},
  };
  const owner = createProjectExecutionSetService(options);
  const set = await owner.prepare(input);
  await owner.attachSession({
    ...origin,
    executionSetId: set.id,
    sessionId: "chat",
    operationId: "attach",
  });
  const revision = (await owner.get({ ...origin, executionSetId: set.id }))!.revision;
  const request = {
    ...origin,
    executionSetId: set.id,
    expectedRevision: revision,
    operationId: "delete",
  };
  await assert.rejects(
    owner.delete!({ ...request, workspaceIdentity: "different-host" }),
    /another project/,
  );
  await assert.rejects(owner.delete!({ ...request, expectedRevision: 0 }), /revision/);
  await assert.rejects(owner.delete!(request), /not all stopped/);
  assert.deepEqual(calls, []);
  stopped = true;
  await assert.rejects(owner.delete!(request), /Injected/);
  const target = { ...origin, executionSetId: set.id };
  const failed = (await owner.get(target))!;
  assert.ok(failed.deletion);
  assert.match(failed.error!, /Injected/);
  await assert.rejects(owner.restore({ ...target, operationId: "restore" }), /delet/);
  await assert.rejects(owner.prepare(input), /delet/);
  await assert.rejects(owner.delete!({ ...request, operationId: "another-delete" }), /operation/);
  fail = false;
  await createProjectExecutionSetService(options).delete!(request);
  assert.equal(await owner.get(target), null);
  assert.equal(
    calls.filter((id) => id === set.repositories[0]!.bindingId).length,
    1,
    "completed binding is not discarded again",
  );
});
