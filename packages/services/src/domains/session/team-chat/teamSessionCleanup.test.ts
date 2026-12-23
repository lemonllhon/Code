import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildRemoteWorkspaceIdentity, type LCodeSessionStateSnapshot } from "@lcode/shared";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import { createLCodeTaskIndexSyncer } from "#src/domains/session/agent-host/lcodeTaskIndexSyncer.js";
import { createLCodeTaskServiceAdapter } from "#src/domains/session/agent-host/lcodeTaskServiceAdapter.js";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import { getConversationWorkspaceDir } from "#src/foundation/paths.js";
import { createTeamSessionCleanup, type TeamCleanupTarget } from "./adapters/teamSessionCleanup.js";
import type { TeamSessionRecord } from "./app/ports.js";

function record(project: TeamSessionRecord["project"]): TeamSessionRecord {
  return {
    roomId: "original-room",
    memberId: "old-member",
    partIndex: 1,
    sessionId: "original-session",
    project,
    completed: false,
  };
}

function fixture(messageCount?: number) {
  const previews: unknown[] = [];
  const deletes: unknown[] = [];
  const target: TeamCleanupTarget = {
    agentService: {
      async cleanupTaskSessions(params) {
        previews.push(params);
        return { sessionIds: ["original-session", "internal"], messageCount };
      },
    },
    taskService: {
      async deleteTask(params) {
        deletes.push(params);
      },
    },
  };
  return { target, previews, deletes };
}

test("cleanup preview reads only message counts and deletes a local worktree task from the original workspace", async () => {
  const { target, previews, deletes } = fixture(59);
  const cleanup = createTeamSessionCleanup(target);
  const session = record({
    workspacePath: "/project",
    workspaceKey: "/project",
    isolation: "worktree",
    executionBindingId: "tree",
  });
  assert.equal(await cleanup.countMessages(session), 59);
  assert.deepEqual(previews, [
    {
      workspacePath: "/project",
      cleanup: {
        workspacePath: "/project",
        rootSessionId: session.sessionId,
        includeMessageCount: true,
      },
    },
  ]);
  assert.deepEqual(deletes, []);
  await cleanup.purge(session);
  assert.deepEqual(deletes, [
    {
      workspacePath: "/project",
      taskId: session.sessionId,
      purgeHistory: true,
      purgeCliSession: true,
    },
  ]);
});

test("a free room uses its original conversation workspace and missing counts are unknown", async () => {
  const { target, deletes } = fixture();
  const cleanup = createTeamSessionCleanup(target);
  assert.equal(await cleanup.countMessages(record(null)), null);
  await cleanup.purge(record(null));
  assert.deepEqual(deletes, [
    {
      workspacePath: getConversationWorkspaceDir(),
      taskId: "original-session",
      purgeHistory: true,
      purgeCliSession: true,
    },
  ]);
});

test("remote session cleanup resolves a fresh attachment per operation, preserves remote identity, and never downgrades to local", async () => {
  const local = fixture(33);
  const remote = fixture(0);
  const workspacePath = "/project";
  const workspaceIdentity = buildRemoteWorkspaceIdentity(workspacePath, {
    kind: "wsl",
    distro: "test",
  });
  const project = {
    workspaceKey: workspaceIdentity,
    workspaceIdentity,
    workspacePath,
    remoteSessionId: "old",
    isolation: "shared" as const,
  };
  const session = record(project);
  let attached = "preview";
  const calls: string[] = [];
  remote.target.agentService.readSession = async (params) => {
    calls.push("read:" + params.remoteSessionId);
    assert.equal(params.workspaceIdentity, workspaceIdentity);
    const backgroundJobs: LCodeSessionStateSnapshot["projection"]["backgroundJobs"] = [
      { taskId: "work", status: "running", cancellable: true },
    ];
    const runtime: LCodeSessionStateSnapshot["runtime"] = {
      eventSeq: 1,
      stateRevision: 1,
      activeTurnId: "turn",
      pendingRequestIds: [],
    };
    const workspace: LCodeSessionStateSnapshot["session"]["workspace"] = {
      workspacePath,
      workspaceKey: workspaceIdentity,
      workspaceIdentity,
    };
    return {
      session: { sessionId: params.sessionId, workspace },
      runtime,
      projection: { backgroundJobs },
    } as LCodeSessionStateSnapshot;
  };
  remote.target.agentService.sendConversationCommandV4 = async (params) => {
    calls.push("cancel:" + params.remoteSessionId);
    assert.equal(params.workspaceIdentity, workspaceIdentity);
    assert.equal(params.envelope.sessionId, session.sessionId);
    assert.deepEqual(params.envelope.payload, { workId: "work" });
    return { status: "accepted", commandId: params.envelope.commandId, revisionAtDecision: 1 };
  };
  const cleanup = createTeamSessionCleanup(local.target, (original) => {
    assert.equal(original.workspaceIdentity, project.workspaceIdentity);
    assert.equal(original.workspacePath, project.workspacePath);
    return attached ? { ...remote.target, remoteSessionId: attached } : null;
  });
  assert.equal(await cleanup.countMessages(session), 0);
  assert.deepEqual(remote.previews, [
    {
      workspacePath,
      workspaceIdentity,
      remoteSessionId: "preview",
      cleanup: {
        workspacePath,
        workspaceIdentity,
        rootSessionId: session.sessionId,
        includeMessageCount: true,
      },
    },
  ]);
  assert.deepEqual(await cleanup.inspectActivity?.(session), {
    activeTurnId: "turn",
    pendingRequestIds: [],
    backgroundWorkIds: ["work"],
  });
  attached = "";
  assert.equal(await cleanup.inspectActivity?.(session), null);
  await assert.rejects(cleanup.cancelBackgroundWork!(session, "work"), /TEAM_DELETE_UNAVAILABLE/);
  await assert.rejects(cleanup.purge(session), /TEAM_DELETE_UNAVAILABLE/);
  await assert.rejects(
    createTeamSessionCleanup(local.target).purge(session),
    /TEAM_DELETE_UNAVAILABLE/,
  );
  await assert.rejects(
    cleanup.purge(record({ ...project, remoteSessionId: undefined })),
    /TEAM_DELETE_UNAVAILABLE/,
  );
  await assert.rejects(
    cleanup.purge(record({ ...project, remoteSessionId: undefined, workspaceIdentity: undefined })),
    /TEAM_DELETE_UNAVAILABLE/,
  );
  assert.deepEqual(remote.deletes, []);
  attached = "reconnected";
  await cleanup.cancelBackgroundWork!(session, "work");
  assert.deepEqual(calls, ["read:preview", "cancel:reconnected"]);
  await cleanup.purge(session);
  assert.deepEqual(remote.deletes, [
    {
      workspacePath,
      workspaceIdentity,
      remoteSessionId: "reconnected",
      taskId: session.sessionId,
      purgeHistory: true,
      purgeCliSession: true,
    },
  ]);
  assert.deepEqual(local.deletes, []);
  assert.deepEqual(local.previews, []);
});

test("task cleanup refusal is never interpreted as success", async () => {
  const { target } = fixture();
  target.taskService.deleteTask = async () => {
    throw new Error("TASK_LOCKED");
  };
  await assert.rejects(createTeamSessionCleanup(target).purge(record(null)), /TASK_LOCKED/);
});

test("real task adapter freezes the hidden CLI family, preserves the same local ID and permits an idempotent retry", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "team-delete-scope-"));
  const taskIndexRepo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  t.after(async () => {
    taskIndexRepo.close();
    await rm(root, { recursive: true, force: true });
  });
  const workspacePath = "/repo";
  const workspaceIdentity = buildRemoteWorkspaceIdentity(workspacePath, {
    kind: "wsl",
    distro: "fixture",
  });
  const remote = record({
    workspacePath,
    workspaceIdentity,
    workspaceKey: workspaceIdentity,
    isolation: "worktree",
  });
  const sameLocalId = { workspacePath, taskId: remote.sessionId };
  await taskIndexRepo.seedTaskMetaIfMissing({
    ...sameLocalId,
    traceId: "local",
    title: "local task",
    mode: "edit",
    createdAt: 1,
    updatedAt: 1,
  });
  const calls: unknown[] = [];
  let ids = [remote.sessionId, "child"];
  const agent: Partial<ILCodeAgentService> = {
    async cleanupTaskSessions({ cleanup }) {
      calls.push(cleanup);
      const queried = ids;
      if (cleanup.sessionIds) ids = [];
      return { sessionIds: queried };
    },
    onAgentRuntimeLifecycle: () => ({ dispose() {} }),
    disposeAll() {},
  };
  const agentService = agent as ILCodeAgentService;
  const taskService = createLCodeTaskServiceAdapter({
    lcodeAgentService: agentService,
    taskIndexRepo,
    taskIndexSyncer: createLCodeTaskIndexSyncer({ agentService, taskIndexRepo }),
  });
  const cleanup = createTeamSessionCleanup(fixture().target, () => ({
    agentService,
    taskService,
    remoteSessionId: "current",
  }));
  await cleanup.purge(remote);
  await cleanup.purge(remote);
  const expected = { workspacePath, workspaceIdentity, rootSessionId: remote.sessionId };
  assert.deepEqual(calls, [
    expected,
    { ...expected, sessionIds: [remote.sessionId, "child"] },
    expected,
  ]);
  assert.equal((await taskIndexRepo.getTaskMeta(sameLocalId))?.title, "local task");
  assert.equal(await taskIndexRepo.getTaskMeta({ ...sameLocalId, workspaceIdentity }), null);
});
