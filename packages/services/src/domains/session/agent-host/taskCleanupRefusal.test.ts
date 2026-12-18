import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { TaskIndexRepo } from "../task-index/taskIndexRepo.js";
import { executeTaskServiceDelete } from "./singleTaskPermanentCleanup.js";

const target = { workspacePath: "/fixture/app", taskId: "chat" };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-task-cleanup-refusal-"));
  const path = join(root, "tasks.sqlite");
  const host = new TaskIndexRepo(path);
  const peer = new TaskIndexRepo(path);
  t.after(async () => {
    host.close();
    peer.close();
    await rm(root, { recursive: true, force: true });
  });
  await host.seedTaskMetaIfMissing({
    ...target,
    traceId: "fixture",
    title: "history",
    mode: "edit",
    createdAt: 1,
    updatedAt: 1,
  });
  return { host, peer };
}

function purge(repo: TaskIndexRepo, dispatch: () => Promise<void>) {
  return executeTaskServiceDelete({
    taskIndexRepo: repo,
    agentService: {
      cleanupTaskSessions: async ({ cleanup }) => {
        if (cleanup.sessionIds) await dispatch();
        return { sessionIds: [target.taskId] };
      },
    },
    params: { ...target, purgeCliSession: true },
    updateIndexedTaskState: () => assert.fail("unexpected soft delete"),
    setOverlay: () => assert.fail("unexpected overlay"),
    emitDeleted: () => {},
    pruneTasks: () => {},
  });
}

// lcodeProtocolClient preserves the JSON-RPC code and data separately from display text.
function rpcError(code: string) {
  return Object.assign(new Error("cleanup failed"), {
    name: "LCodeProtocolClientError",
    code: -32603,
    data: { code },
  });
}

test("a confirmed busy or stale-scope refusal leaves the existing task lockable from another Host", async (t) => {
  const { host, peer } = await fixture(t);
  for (const code of ["TASK_CLEANUP_BUSY", "TASK_CLEANUP_SCOPE_CHANGED"]) {
    const refusal = rpcError(code);
    await assert.rejects(
      purge(host, () => Promise.reject(refusal)),
      (err) => err === refusal,
    );
    assert.equal((await peer.setTaskLocked({ ...target, locked: true })).locked, true);
    await peer.setTaskLocked({ ...target, locked: false });
  }
});

for (const [reason, unknownOutcome] of [
  ["lost reply", new Error("Task session is running; stop it before deleting the task")],
  ["storage failure after partial cleanup", rpcError("EBUSY")],
] as const) {
  test(`one Host's refusal does not release a peer's unconfirmed purge: ${reason}`, async (t) => {
    const { host, peer } = await fixture(t);
    await assert.rejects(
      purge(peer, () => Promise.reject(unknownOutcome)),
      (err) => err === unknownOutcome,
    );
    const refusal = rpcError("TASK_CLEANUP_BUSY");
    await assert.rejects(
      purge(host, () => Promise.reject(refusal)),
      (err) => err === refusal,
    );
    await assert.rejects(peer.setTaskLocked({ ...target, locked: true }), {
      code: "TASK_CLEANUP_PENDING",
    });

    await purge(host, () => Promise.resolve());
    assert.deepEqual(await peer.listDeletedTaskIds(target), [target.taskId]);
    await assert.rejects(peer.setTaskLocked({ ...target, locked: true }), {
      code: "TASK_NOT_ACTIVE",
    });
  });
}
