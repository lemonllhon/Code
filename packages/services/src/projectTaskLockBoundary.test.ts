import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ILCodeAgentService } from "./domains/session/agent-host/lcodeAgent.js";
import { createLCodeTaskIndexSyncer } from "./domains/session/agent-host/lcodeTaskIndexSyncer.js";
import { createLCodeTaskServiceAdapter } from "./domains/session/agent-host/lcodeTaskServiceAdapter.js";
import { TaskIndexRepo } from "./domains/session/task-index/taskIndexRepo.js";
import {
  finalizeRemovedProjectTasks,
  setProjectMemberTaskArchived,
} from "./domains/session/agent-host/projectTaskCleanup.js";

test("a workset skips locked chats on archive; only its local lifecycle port can settle an explicit removal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-workset-lock-"));
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  t.after(async () => {
    repo.close();
    await rm(root, { recursive: true, force: true });
  });
  const stub: Partial<ILCodeAgentService> = {
    onAgentRuntimeLifecycle: () => ({ dispose() {} }),
    getWorkspaceRuntimeIdentity: async ({ workspacePath, workspaceIdentity }) => ({
      generation: 1,
      identity: "fixture",
      workspaceKey: workspaceIdentity ?? workspacePath,
    }),
    disposeAll() {},
  };
  const agent = stub as ILCodeAgentService;
  const service = createLCodeTaskServiceAdapter({
    lcodeAgentService: agent,
    taskIndexRepo: repo,
    taskIndexSyncer: createLCodeTaskIndexSyncer({ agentService: agent, taskIndexRepo: repo }),
  });
  const scope = { workspacePath: "/fixture/source" };
  const locked = { ...scope, taskId: "keep" };
  const other = { ...scope, taskId: "other" };
  const remote = { ...locked, workspaceIdentity: "different-owner" };
  for (const target of [locked, other, remote]) {
    await repo.syncTaskMeta({
      meta: {
        ...target,
        title: target.taskId,
        mode: "edit",
        traceId: "trace",
        createdAt: 1,
        updatedAt: 1,
      },
    });
  }
  await service.setTaskLocked({ ...locked, locked: true });
  await setProjectMemberTaskArchived(service, locked, true);
  await setProjectMemberTaskArchived(service, other, true);
  assert.deepEqual(
    (await repo.listTaskMetas({ ...scope, archived: true })).map((task) => task.taskId),
    ["other"],
  );
  await assert.rejects(service.deleteTask({ ...locked, purgeHistory: true }), {
    code: "TASK_LOCKED",
  });
  await service[finalizeRemovedProjectTasks](scope, [locked.taskId]);
  assert.equal(await repo.getTaskMeta(locked), null);
  assert.equal((await repo.getTaskMeta(remote))?.taskId, locked.taskId);
  assert.equal((await repo.getTaskMeta(other))?.taskId, other.taskId);
});
