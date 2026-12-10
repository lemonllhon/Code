import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  buildRemoteWorkspaceIdentity,
  lcodeSessionStateSnapshotSchema,
  LCODE_PROTOCOL_NAME,
  LCODE_PROTOCOL_VERSION,
  resolveWorktreeProjectScope,
  type LCodeTaskMeta,
  type LCodeWorkspaceEvent,
} from "@lcode/shared";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import { createLCodeTaskIndexSyncer } from "./lcodeTaskIndexSyncer.js";
import { createLCodeTaskServiceAdapter } from "./lcodeTaskServiceAdapter.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import {
  windowHostControllerTaskRowSchema,
  V4_WIRE_PROTOCOL_VERSION,
  type SessionsIndexTopicWireCandidate,
} from "@lcode/shared/lcode-protocol-v4";
import { Emitter } from "@lcode/rpc";

const source = { workspacePath: "/checkouts/task" };
const origin = { workspacePath: "/project" };
const workspace = {
  ...source,
  executionBindingId: "binding",
  originWorkspacePath: origin.workspacePath,
};
const meta: LCodeTaskMeta = {
  ...source,
  taskId: "session",
  traceId: "trace",
  title: "用户改过的标题",
  provider: "glm",
  mode: "build",
  status: "completed",
  unreadAt: 7,
  createdAt: 1,
  updatedAt: 2,
};

test("真实 SQLite 重开及 Controller 校验均保留成员与整组引用", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-member-meta-"));
  const path = join(dir, "tasks.sqlite");
  let repo = new TaskIndexRepo(path);
  const executionSetMember = { executionSetId: "a".repeat(32), repositoryId: "b".repeat(32) };
  const executionSetRef = {
    executionSetId: executionSetMember.executionSetId,
    projectId: "project",
    origin,
    bindings: [
      { repositoryId: executionSetMember.repositoryId, bindingId: "c".repeat(32), ...source },
    ],
  };
  const rows: LCodeTaskMeta[] = [
    { ...meta, ...origin, taskId: "member", executionBindingId: "binding", executionSetMember },
    { ...meta, ...origin, taskId: "set", executionBindingId: "binding", executionSetRef },
  ];
  const verify = (actual: LCodeTaskMeta | null, expected: LCodeTaskMeta) => {
    assert.ok(actual);
    assert.deepEqual(actual.executionSetMember, expected.executionSetMember);
    assert.deepEqual(actual.executionSetRef, expected.executionSetRef);
    const row = windowHostControllerTaskRowSchema.parse({
      address: { ...origin, taskId: actual.taskId },
      meta: actual,
      membership: { pinned: false, archived: false, active: true },
      sourceAvailability: "online",
      liveStatus: "completed",
    });
    assert.deepEqual(row.meta.executionSetMember, expected.executionSetMember);
    assert.deepEqual(row.meta.executionSetRef, expected.executionSetRef);
    assert.equal(row.meta.executionBindingId, "binding");
  };
  try {
    for (const row of rows) verify(await repo.syncTaskMeta({ meta: row }), row);
    repo.close();
    repo = new TaskIndexRepo(path);
    for (const row of rows) verify(await repo.getTaskMeta(row), row);
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("首次冷索引无需读取完整会话便保存成员标记", { timeout: 5000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-member-seed-"));
  const repo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  const frames = new Emitter<SessionsIndexTopicWireCandidate>();
  const seeded = Promise.withResolvers<void>();
  const seed = repo.seedTaskMetaIfMissing.bind(repo);
  repo.seedTaskMetaIfMissing = async (input) => {
    const result = await seed(input);
    seeded.resolve();
    return result;
  };
  const executionSetMember = { executionSetId: "a".repeat(32), repositoryId: "b".repeat(32) };
  const agentService = {
    onDynamicSessionsIndexFrame: () => frames.event,
    onDynamicWorkspaceConfigFrame: () => () => ({ dispose() {} }),
    async subscribeSessionsIndexV4() {
      const topic = `sessions-index/${origin.workspacePath}`;
      frames.fire({
        wireVersion: V4_WIRE_PROTOCOL_VERSION,
        kind: "complete",
        deliveryKind: "initial",
        logicalFrameId: "initial",
        logicalFrameOrdinal: 1,
        topic,
        subscriptionId: "index",
        frame: {
          topic,
          subscriptionId: "index",
          fromSeq: 0,
          toSeq: 1,
          sentAt: 1,
          payload: {
            kind: "snapshot",
            snapshot: {
              protocolVersion: 1,
              workspaceId: origin.workspacePath,
              logEpoch: "epoch",
              sessions: [
                {
                  sessionId: meta.taskId,
                  workspaceId: origin.workspacePath,
                  title: meta.title,
                  phase: "completedSuccess",
                  sessionEnded: true,
                  hasBackgroundWork: false,
                  createdAt: 1,
                  lastActivityAt: 2,
                  executionBindingId: "binding",
                  executionSetMember,
                },
              ],
            },
          },
        },
      });
      return { ack: { subscriptionId: "index", mode: "snapshot", logEpoch: "epoch" } };
    },
    async subscribeWorkspaceConfigV4() {
      return { ack: { subscriptionId: "config", mode: "snapshot", logEpoch: "epoch" } };
    },
    async unsubscribeSessionsIndexV4() {},
    async unsubscribeWorkspaceConfigV4() {},
  } as unknown as ILCodeAgentService;
  const syncer = createLCodeTaskIndexSyncer({ agentService, taskIndexRepo: repo });
  try {
    syncer.ensureWorkspaceSubscription(origin);
    await seeded.promise;
    const stored = await repo.getTaskMeta({ ...origin, taskId: meta.taskId });
    assert.deepEqual(stored?.executionSetMember, executionSetMember);
    assert.equal(stored?.executionBindingId, "binding");
  } finally {
    syncer.disposeAll();
    frames.dispose();
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("项目归属只使用已绑定的来源，独立保留远端 identity", () => {
  assert.deepEqual(resolveWorktreeProjectScope(workspace), origin);
  assert.deepEqual(
    resolveWorktreeProjectScope({ ...source, originWorkspacePath: "/other" }),
    source,
  );
  const target = { kind: "docker", container: "fixture-host" } as const;
  const workspaceIdentity = buildRemoteWorkspaceIdentity(source.workspacePath, target);
  const originWorkspaceIdentity = buildRemoteWorkspaceIdentity(origin.workspacePath, target);
  assert.deepEqual(
    resolveWorktreeProjectScope({ ...workspace, workspaceIdentity, originWorkspaceIdentity }),
    { ...origin, workspaceIdentity: originWorkspaceIdentity },
  );
  // 本地来源没有 identity 时，不能借用工作树的执行 identity 当项目身份。
  assert.deepEqual(resolveWorktreeProjectScope({ ...workspace, workspaceIdentity }), origin);
});

test("旧工作树索引迁回原项目，保留产品状态、分组和顺序且幂等", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-worktree-index-"));
  const path = join(dir, "tasks.sqlite");
  const repo = new TaskIndexRepo(path);
  let db: DatabaseSync | undefined;
  try {
    await repo.syncTaskMeta({
      meta,
      pinned: true,
      archived: true,
      titleOverridden: true,
      searchableText: "历史正文",
    });
    const group = await repo.createTaskGroup({ title: "自定义分组" });
    db = new DatabaseSync(path);
    db.prepare(`INSERT INTO task_group_members
      (group_id, workspace_key, workspace_path, workspace_identity, task_id, sort_order, added_at, created_at, updated_at)
      VALUES (?, ?, ?, NULL, ?, 23, 1, 1, 2)`).run(
      group.id,
      source.workspacePath,
      source.workspacePath,
      meta.taskId,
    );
    db.prepare(`INSERT INTO task_group_view_node_orders
      (node_type, node_key, sort_order, created_at, updated_at) VALUES ('task', ?, 42, 1, 2)`).run(
      JSON.stringify([source.workspacePath, meta.taskId]),
    );
    assert.equal(await repo.reconcileWorktreeTaskScope({ taskId: meta.taskId, workspace }), true);
    assert.equal(await repo.reconcileWorktreeTaskScope({ taskId: meta.taskId, workspace }), false);
    assert.equal(await repo.getTaskMeta({ ...source, taskId: meta.taskId }), null);
    const migrated = await repo.getTaskMeta({ ...origin, taskId: meta.taskId });
    assert.equal(migrated?.title, meta.title);
    assert.equal(migrated?.unreadAt, 7);
    const row = db
      .prepare(
        "SELECT pinned, archived, title_overridden, searchable_text FROM tasks WHERE workspace_key = ?",
      )
      .get(origin.workspacePath);
    assert.deepEqual(
      { ...row },
      { pinned: 1, archived: 1, title_overridden: 1, searchable_text: "历史正文" },
    );
    const member = db
      .prepare(
        "SELECT workspace_key, workspace_path, group_id, sort_order FROM task_group_members WHERE task_id = ?",
      )
      .get(meta.taskId);
    assert.deepEqual(
      { ...member },
      {
        workspace_key: origin.workspacePath,
        workspace_path: origin.workspacePath,
        group_id: group.id,
        sort_order: 23,
      },
    );
    assert.equal(
      db
        .prepare("SELECT sort_order FROM task_group_view_node_orders WHERE node_key = ?")
        .get(JSON.stringify([origin.workspacePath, meta.taskId]))?.sort_order,
      42,
    );
  } finally {
    db?.close();
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("原项目已有状态优先，错放行不能覆盖，远端同路径不跨 Host 迁移", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-worktree-scope-"));
  const repo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  try {
    await repo.syncTaskMeta({ meta, pinned: true });
    await repo.syncTaskMeta({
      meta: { ...meta, ...origin, title: "原项目标题" },
      titleOverridden: true,
    });
    assert.equal(await repo.reconcileWorktreeTaskScope({ taskId: meta.taskId, workspace }), true);
    assert.equal((await repo.getTaskMeta({ ...origin, taskId: meta.taskId }))?.title, "原项目标题");
    const hostA = { kind: "docker", container: "host-a" } as const;
    const hostB = { kind: "docker", container: "host-b" } as const;
    const identityA = buildRemoteWorkspaceIdentity(source.workspacePath, hostA);
    await repo.syncTaskMeta({ meta: { ...meta, workspaceIdentity: identityA } });
    assert.equal(
      await repo.reconcileWorktreeTaskScope({
        taskId: meta.taskId,
        workspace: {
          ...workspace,
          workspaceIdentity: buildRemoteWorkspaceIdentity(source.workspacePath, hostB),
          originWorkspaceIdentity: buildRemoteWorkspaceIdentity(origin.workspacePath, hostB),
        },
      }),
      false,
    );
    assert.ok(
      await repo.getTaskMeta({ ...source, workspaceIdentity: identityA, taskId: meta.taskId }),
    );
  } finally {
    repo.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("桌面索引广播与手机 replayable 快照都归属原项目，执行路径保持工作树", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-worktree-projection-"));
  const repo = new TaskIndexRepo(join(dir, "tasks.sqlite"));
  const snapshot = lcodeSessionStateSnapshotSchema.parse({
    protocol: { name: LCODE_PROTOCOL_NAME, version: LCODE_PROTOCOL_VERSION },
    session: {
      sessionId: meta.taskId,
      workspace: { ...workspace, workspaceKey: source.workspacePath },
      sessionKind: "interactive",
      title: meta.title,
      mode: "build",
      status: "idle",
      createdAt: 1,
      updatedAt: 2,
    },
    settings: {
      model: { available: [] },
      thoughtLevel: { enabled: false, available: [] },
      mode: { current: "build" },
    },
    projection: {
      sessionId: meta.taskId,
      status: "idle",
      mode: "build",
      turnCount: 0,
      totalTokenCount: 0,
      contextUsed: 0,
      contextWindow: 200000,
      pendingPermissions: [],
      activeToolCalls: [],
      backgroundJobs: [],
    },
    runtime: { eventSeq: 4, stateRevision: 3, pendingRequestIds: [] },
    messages: [],
    slashCommands: [],
  });
  const agentService = {
    async resumeSession() {
      return snapshot;
    },
    onAgentRuntimeLifecycle: () => ({ dispose() {} }),
    getWorkspaceRuntimeIdentity: () => null,
    disposeAll() {},
  } as unknown as ILCodeAgentService;
  const syncer = createLCodeTaskIndexSyncer({ agentService, taskIndexRepo: repo });
  const service = createLCodeTaskServiceAdapter({
    lcodeAgentService: agentService,
    taskIndexRepo: repo,
    taskIndexSyncer: syncer,
  });
  const events: LCodeWorkspaceEvent[] = [];
  const subscription = syncer.onDynamicWorkspaceEvent(origin)((event) => events.push(event));
  try {
    await repo.syncTaskMeta({ meta });
    assert.equal(
      (await service.getTaskMeta({ ...source, taskId: meta.taskId, indexOnly: true }))?.taskId,
      meta.taskId,
    );
    await assert.rejects(service.getTaskConfigOptions({ taskId: meta.taskId }), {
      code: "LCODE_SESSION_TARGET_NOT_FOUND",
    });
    const indexed = await syncer.syncSnapshotAndBroadcast(snapshot, {
      broadcastReason: "task_meta_changed",
    });
    assert.equal(indexed.workspacePath, origin.workspacePath);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.workspacePath, origin.workspacePath);
    assert.equal(await repo.getTaskMeta({ ...source, taskId: meta.taskId }), null);
    for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
      await repo.syncTaskMeta({ meta });
      const before: number = events.length;
      const result = await service.getTaskSnapshot({ ...origin, taskId: meta.taskId, clientMode });
      assert.equal(result?.meta.workspacePath, origin.workspacePath);
      assert.equal(events.length, before + 1);
      assert.equal(await repo.getTaskMeta({ ...source, taskId: meta.taskId }), null);
    }
    assert.equal(snapshot.session.workspace.workspacePath, source.workspacePath);
  } finally {
    subscription.dispose();
    // Host 创建的实例持有本地清理入口，RPC 的 ILCodeTaskService 不暴露该生命周期方法。
    (service as typeof service & { disposeAll(): void }).disposeAll();
    await rm(dir, { recursive: true, force: true });
  }
});
