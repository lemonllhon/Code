import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { LCODE_AGENT_PROVIDER, type LCodeTaskMeta } from "@lcode/shared";
import { TaskIndexRepo } from "../task-index/taskIndexRepo.js";
import { TASK_INDEX_SCHEMA } from "../task-index/tasksDatabase/schema-v1.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import { createLCodeTaskIndexSyncer } from "./lcodeTaskIndexSyncer.js";
import { createLCodeTaskServiceAdapter } from "./lcodeTaskServiceAdapter.js";

const target = { workspacePath: "/fixture/app", taskId: "chat" };
const meta: LCodeTaskMeta = {
  ...target,
  traceId: "fixture",
  title: "history",
  mode: "edit",
  status: "completed",
  provider: LCODE_AGENT_PROVIDER,
  createdAt: 1,
  updatedAt: 1,
};
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-task-lock-"));
  const path = join(root, "tasks.sqlite");
  const repos: TaskIndexRepo[] = [];
  t.after(async () => {
    for (const repo of repos) repo.close();
    await rm(root, { recursive: true, force: true });
  });
  function host(cleanupTaskSessions?: ILCodeAgentService["cleanupTaskSessions"]) {
    const repo = new TaskIndexRepo(path);
    repos.push(repo);
    const calls: string[] = [];
    const agent: Partial<ILCodeAgentService> = {
      cleanupTaskSessions:
        cleanupTaskSessions ??
        (async ({ cleanup }) => {
          calls.push(`${cleanup.sessionIds ? "purge" : "query"}:${cleanup.rootSessionId}`);
          return { sessionIds: [cleanup.rootSessionId] };
        }),
      resumeSession: async () => {
        calls.push("resume");
        throw new Error("unexpected CLI seed");
      },
      onAgentRuntimeLifecycle: () => ({ dispose() {} }),
      getWorkspaceRuntimeIdentity: async ({ workspacePath, workspaceIdentity }) => ({
        generation: 1,
        identity: "fixture",
        workspaceKey: workspaceIdentity ?? workspacePath,
      }),
      disposeAll() {},
    };
    const agentService = agent as ILCodeAgentService;
    const service = createLCodeTaskServiceAdapter({
      lcodeAgentService: agentService,
      taskIndexRepo: repo,
      taskIndexSyncer: createLCodeTaskIndexSyncer({ agentService, taskIndexRepo: repo }),
    });
    return { service, repo, calls };
  }
  return { path, host };
}

test("legacy task starts unlocked; only the explicit lock write persists and broadcasts its scoped meta", async (t) => {
  const { path, host } = await fixture(t);
  const old = new DatabaseSync(path);
  try {
    old.exec(TASK_INDEX_SCHEMA);
    old
      .prepare(
        "INSERT INTO tasks(workspace_key,workspace_path,task_id,created_at,updated_at,meta_json) VALUES(?,?,?,?,?,?)",
      )
      .run(target.workspacePath, target.workspacePath, target.taskId, 1, 1, JSON.stringify(meta));
  } finally {
    old.close();
  }
  const { service, repo } = host();
  assert.equal(Boolean((await repo.getTaskMeta(target))?.locked), false);
  const remote = { ...target, workspaceIdentity: "other-source" };
  await repo.syncTaskMeta({ meta: { ...meta, ...remote, locked: true } });
  const events: unknown[] = [];
  const sub = service.onDynamicWorkspaceEvent(target.workspacePath)((event) => {
    if (event.type === "workspace_task_list_changed") events.push([event.reason, event.taskMeta]);
  });
  t.after(() => sub.dispose());
  const locked = await service.setTaskLocked({ ...target, locked: true });
  assert.equal(locked.locked, true);
  assert.deepEqual(events, [["task_meta_changed", locked]]);
  assert.equal((await service.setTaskLocked({ ...target, locked: true })).locked, true);
  assert.equal((await repo.syncTaskMeta({ meta: { ...meta, locked: false } })).locked, true);
  assert.equal(Boolean((await repo.getTaskMeta(remote))?.locked), false);
  assert.equal(
    Boolean((await repo.seedTaskMetaIfMissing({ ...locked, taskId: "fork" })).locked),
    false,
  );
  const { repo: reopened, service: peer } = host();
  assert.equal((await peer.getTaskMeta(target))?.locked, true);
  assert.equal(
    (await peer.listTasks(target)).find((row) => row.taskId === target.taskId)?.locked,
    true,
  );
  const query = await reopened.queryTaskList({
    kind: "active",
    workspaceScopes: [target],
    sortBy: "updated",
  });
  assert.equal(query.items.find((row) => row.taskId === target.taskId)?.locked, true);
  assert.equal((await service.setTaskLocked({ ...target, locked: false })).locked, false);
  assert.equal(Boolean((await reopened.getTaskMeta(target))?.locked), false);
});

test("locked task rejects every destructive path without CLI seed, cleanup, tombstone or list event", async (t) => {
  const { host } = await fixture(t);
  const { repo, service, calls } = host();
  await repo.syncTaskMeta({ meta, searchableText: "private transcript" });
  await service.setTaskLocked({ ...target, locked: true });
  const events: string[] = [];
  const sub = service.onDynamicWorkspaceEvent(target.workspacePath)((event) => {
    if (event.type === "workspace_task_list_changed") events.push(event.reason);
  });
  t.after(() => sub.dispose());
  await assert.rejects(service.archiveTask(target), { code: "TASK_LOCKED" });
  for (const options of [{}, { purgeHistory: true }, { purgeCliSession: true }]) {
    await assert.rejects(service.deleteTask({ ...target, ...options }), { code: "TASK_LOCKED" });
  }
  assert.deepEqual(await repo.archiveStaleTasks({ ...target, olderThanDays: 1 }), []);
  assert.equal(await service.deleteArchivedTask(target), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(events, []);
  assert.deepEqual(await repo.listDeletedTaskIds(target), []);
  assert.equal(
    (
      await repo.queryTaskList({
        kind: "active",
        workspaceScopes: [target],
        sortBy: "updated",
        search: "transcript",
      })
    ).total,
    1,
  );
  assert.equal((await service.setTaskPinned({ ...target, pinned: true })).locked, true);
  await assert.rejects(service.setTaskLocked({ ...target, locked: "false" as never }));
  await service.setTaskLocked({ ...target, locked: false });
  await service.archiveTask(target);
  await assert.rejects(service.setTaskLocked({ ...target, locked: true }));
  await service.unarchiveTask(target);
  await service.deleteTask(target);
  await assert.rejects(service.setTaskLocked({ ...target, locked: true }));
  await assert.rejects(service.setTaskLocked({ ...target, taskId: "never-indexed", locked: true }));
  assert.deepEqual(calls, []);
});

test("archive batch skips protected rows individually and purges only the other archived targets", async (t) => {
  const { host, path } = await fixture(t);
  const { repo, service, calls } = host();
  await repo.syncTaskMeta({ meta });
  await service.setTaskLocked({ ...target, locked: true });
  // 模拟历史不一致的“归档且上锁”行：即使归档列表确有此项也不能跨过 CLI 门禁。
  const db = new DatabaseSync(path);
  try {
    db.prepare("UPDATE tasks SET archived=1 WHERE workspace_key=? AND task_id=?").run(
      target.workspacePath,
      target.taskId,
    );
  } finally {
    db.close();
  }
  await repo.syncTaskMeta({ meta: { ...meta, taskId: "other" }, archived: true });
  assert.equal(await service.deleteArchivedTask(target), false);
  assert.deepEqual(
    await service.deleteArchivedTasks({ ...target, taskIds: ["chat", "other", "missing", "chat"] }),
    {
      deletedTaskIds: ["other"],
      skippedTaskIds: ["chat", "missing"],
      failedTaskIds: [],
    },
  );
  assert.deepEqual(calls, ["query:other", "purge:other"]);
  assert.equal((await repo.getTaskMeta(target))?.locked, true);
});

test("another Host can restore and lock during archived CLI inspection; stale batch does not dispatch purge", async (t) => {
  const { host } = await fixture(t);
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const phases: string[] = [];
  const { repo, service } = host(async ({ cleanup }) => {
    phases.push(cleanup.sessionIds ? "purge" : "query");
    if (!cleanup.sessionIds) {
      entered.resolve();
      await release.promise;
    }
    return { sessionIds: [target.taskId] };
  });
  const { service: peer } = host();
  await repo.syncTaskMeta({ meta, archived: true });
  const deletion = service.deleteArchivedTasks({ ...target, taskIds: [target.taskId] });
  try {
    await entered.promise;
    await peer.unarchiveTask(target);
    await peer.setTaskLocked({ ...target, locked: true });
  } finally {
    release.resolve();
    await deletion;
  }
  assert.deepEqual(await deletion, {
    deletedTaskIds: [],
    skippedTaskIds: [target.taskId],
    failedTaskIds: [],
  });
  assert.deepEqual(phases, ["query"]);
  assert.equal((await repo.getTaskMeta(target))?.locked, true);
});

test("a delete admitted to the CLI and a second Host's lock cannot both succeed", async (t) => {
  const { host } = await fixture(t);
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const { repo, service } = host(async ({ cleanup }) => {
    if (cleanup.sessionIds) {
      entered.resolve();
      await release.promise;
    }
    return { sessionIds: [target.taskId] };
  });
  const { service: peer } = host();
  await repo.syncTaskMeta({ meta });
  const deletion = service.deleteTask({ ...target, purgeCliSession: true });
  try {
    await entered.promise;
    await assert.rejects(peer.setTaskLocked({ ...target, locked: true }), {
      code: "TASK_CLEANUP_PENDING",
    });
  } finally {
    release.resolve();
    await deletion;
  }
  assert.equal(await repo.getTaskMeta(target), null);
  await assert.rejects(peer.setTaskLocked({ ...target, locked: true }));
});

test("read-only inspection failure leaves lock available; ambiguous purge failure permits explicit deletion retry, not locking", async (t) => {
  const { host } = await fixture(t);
  let failure: "query" | "purge" | undefined = "query";
  const { repo, service } = host(async ({ cleanup }) => {
    if ((cleanup.sessionIds ? "purge" : "query") === failure) throw new Error("transport lost");
    return { sessionIds: [target.taskId] };
  });
  await repo.syncTaskMeta({ meta });
  const purge = () => service.deleteTask({ ...target, purgeCliSession: true });
  await assert.rejects(purge(), /transport lost/);
  await service.setTaskLocked({ ...target, locked: true });
  await service.setTaskLocked({ ...target, locked: false });
  failure = "purge";
  await assert.rejects(purge(), /transport lost/);
  assert.ok(await repo.getTaskMeta(target));
  const { service: peer } = host();
  await assert.rejects(peer.setTaskLocked({ ...target, locked: true }), {
    code: "TASK_CLEANUP_PENDING",
  });
  failure = undefined;
  await purge();
  assert.equal(await repo.getTaskMeta(target), null);
});
