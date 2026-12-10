import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectServiceMemoryDiagnostics } from "#src/foundation/lifecycle/memoryDiagnostics.js";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import { createLCodeAgentIdleWatchdog } from "./lcodeAgentIdleWatchdog.js";
import type { ILCodeAgentService } from "./lcodeAgent.js";
import { createLCodeTaskIndexSyncer } from "./lcodeTaskIndexSyncer.js";
import { createLCodeTaskServiceAdapter } from "./lcodeTaskServiceAdapter.js";

test("deleteWorkspaceTasks and releaseWorkspacePreparation clear overlays and empty emitters from Host memory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-task-memory-cleanup-"));
  const repo = new TaskIndexRepo(join(root, "tasks.sqlite"));
  t.after(async () => {
    repo.close();
    await rm(root, { recursive: true, force: true });
  });

  const scope = { workspacePath: "/fixture/reclaim-project" };
  const agent = {
    cleanupWorkspaceSessions: async () => ({ sessionIds: ["task-1", "task-2", "task-3"] }),
    disposeWorkspace: async () => {},
    onAgentRuntimeLifecycle: () => ({ dispose() {} }),
    getWorkspaceRuntimeIdentity: () => null,
    disposeAll() {},
  } as unknown as ILCodeAgentService;
  const syncer = createLCodeTaskIndexSyncer({ agentService: agent, taskIndexRepo: repo });
  const service = createLCodeTaskServiceAdapter({
    lcodeAgentService: agent,
    taskIndexRepo: repo,
    taskIndexSyncer: syncer,
  });

  for (const taskId of ["task-1", "task-2", "task-3"]) {
    await repo.syncTaskMeta({
      meta: {
        ...scope,
        taskId,
        traceId: "trace",
        title: `Title ${taskId}`,
        mode: "edit",
        createdAt: 1,
        updatedAt: 1,
      },
    });
    await service.archiveTask({ ...scope, taskId });
  }
  const beforeDelete = collectServiceMemoryDiagnostics();
  assert.ok((beforeDelete["task.overlays"] ?? 0) >= 3);

  await service.deleteWorkspaceTasks(scope);
  const afterDelete = collectServiceMemoryDiagnostics();
  assert.equal(afterDelete["task.overlays"], 0);
  assert.equal(afterDelete["task.taskEmitters"], 0);
});

test("lcodeAgentIdleWatchdog reclaims unrouted local Agents and disconnects without touching active routes", async () => {
  const released: string[] = [];
  const live = new Map<string, { workspacePath: string; workspaceIdentity?: string }>([
    ["ws-a", { workspacePath: "/ws/a", workspaceIdentity: "ws-a" }],
    ["ws-b", { workspacePath: "/ws/b", workspaceIdentity: "ws-b" }],
  ]);

  const watchdog = createLCodeAgentIdleWatchdog({
    timeoutMs: 25,
    listLiveWorkspaces: () => [...live.values()],
    releaseIdleWorkspace: async ({ workspaceIdentity, workspacePath }) => {
      const key = workspaceIdentity ?? workspacePath;
      released.push(key);
      live.delete(key);
      return true;
    },
  });

  // ws-a holds an active conversation route; ws-b is an out-of-band / unrouted spawn.
  watchdog.onRouteAdded({ workspacePath: "/ws/a", workspaceIdentity: "ws-a" }, "conversation/s1");
  watchdog.noteWorkspaceActivity({ workspacePath: "/ws/a", workspaceIdentity: "ws-a" });
  watchdog.noteWorkspaceActivity({ workspacePath: "/ws/b", workspaceIdentity: "ws-b" });

  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(released, ["ws-b"]);

  // Simulate renderer reload/disconnect dropping ws-a's last route and reconciling after short grace.
  watchdog.onRouteRemoved("ws-a", "conversation/s1");
  watchdog.reconcileAfterPortDisconnect(15);
  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.deepEqual(released, ["ws-b", "ws-a"]);
  watchdog.clearWorkspace();
});
