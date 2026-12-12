import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { TaskIndexRepo } from "../task-index/taskIndexRepo.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import {
  executeArchivedTaskDelete,
  executeArchivedTasksBatchDelete,
  executeTaskServiceDelete,
} from "./singleTaskPermanentCleanup.js";

test("singleTaskPermanentCleanup purges CLI sessions, scrubs tasks-index tombstones, and skips unarchived rows in archive delete", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-single-task-delete-"));
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  const cliCalls: Array<{
    workspacePath: string;
    workspaceIdentity?: string;
    rootSessionId: string;
    sessionIds?: string[];
  }> = [];
  const pruned: string[][] = [];
  const emitted: string[] = [];

  try {
    for (const taskId of ["active-1", "archived-1", "active-2"]) {
      await repo.seedTaskMetaIfMissing({
        taskId,
        workspacePath: "/repo",
        traceId: `trace-${taskId}`,
        title: `secret-${taskId}`,
        mode: "edit",
        createdAt: 1,
        updatedAt: 1,
      });
    }
    await repo.updateTaskState({
      workspacePath: "/repo",
      taskId: "archived-1",
      patch: { archived: true },
    });

    const agentService: Pick<ILCodeAgentService, "cleanupTaskSessions"> = {
      cleanupTaskSessions: async (params) => {
        cliCalls.push(params.cleanup);
        return {
          sessionIds: [params.cleanup.rootSessionId, `${params.cleanup.rootSessionId}:sub`],
        };
      },
    };

    await executeTaskServiceDelete({
      agentService,
      taskIndexRepo: repo,
      updateIndexedTaskState: (target, patch) => repo.updateTaskState({ ...target, patch }),
      setOverlay: () => {},
      emitDeleted: (target) => emitted.push(target.taskId ?? "batch"),
      pruneTasks: (_scope, ids) => pruned.push([...ids]),
      params: {
        workspacePath: "/repo",
        taskId: "active-1",
        purgeHistory: true,
        purgeCliSession: true,
      },
    });

    assert.deepEqual(cliCalls, [
      { workspacePath: "/repo", rootSessionId: "active-1" },
      {
        workspacePath: "/repo",
        rootSessionId: "active-1",
        sessionIds: ["active-1", "active-1:sub"],
      },
    ]);
    assert.equal(await repo.getTaskMeta({ workspacePath: "/repo", taskId: "active-1" }), null);

    cliCalls.length = 0;
    const skippedActive = await executeArchivedTaskDelete({
      agentService,
      taskIndexRepo: repo,
      emitDeleted: (target) => emitted.push(target.taskId ?? "batch"),
      pruneTasks: (_scope, ids) => pruned.push([...ids]),
      params: { workspacePath: "/repo", taskId: "active-2" },
    });
    assert.equal(skippedActive, false);
    assert.equal(cliCalls.length, 0);
    assert.equal(
      (await repo.getTaskMeta({ workspacePath: "/repo", taskId: "active-2" }))?.title,
      "secret-active-2",
    );

    const batch = await executeArchivedTasksBatchDelete({
      agentService,
      taskIndexRepo: repo,
      emitDeleted: (target) => emitted.push(target.taskId ?? "batch"),
      pruneTasks: (_scope, ids) => pruned.push([...ids]),
      onItemFailure: () => {},
      params: { workspacePath: "/repo", taskIds: ["archived-1", "active-2"] },
    });
    assert.deepEqual(batch, {
      deletedTaskIds: ["archived-1"],
      skippedTaskIds: ["active-2"],
      failedTaskIds: [],
    });
    assert.equal(cliCalls.length, 2);
    assert.equal(cliCalls[0]!.rootSessionId, "archived-1");
    assert.equal(await repo.getTaskMeta({ workspacePath: "/repo", taskId: "archived-1" }), null);
    assert.ok(await repo.getTaskMeta({ workspacePath: "/repo", taskId: "active-2" }));
  } finally {
    repo.close();
    await rm(root, { recursive: true, force: true });
  }
});
