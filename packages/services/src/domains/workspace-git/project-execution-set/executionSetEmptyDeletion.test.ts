import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  executionSetSnapshotSchema,
  projectContextForDefinition,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import type {
  IWorktreeHostService,
  WorktreeBinding,
} from "#src/domains/workspace-git/worktree/contract.js";
import { createExecutionSetStore } from "./adapters/store.js";
import { createProjectExecutionSetService } from "./node.js";

async function fixture(t: { after(action: () => Promise<void>): void }) {
  const dataDir = await mkdtemp(join(tmpdir(), "lcode-empty-execution-set-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const origin = { workspacePath: "/fixture/repo" };
  const store = createExecutionSetStore(dataDir);
  const projectContext = projectContextForDefinition(
    {
      id: "project",
      name: "Suite",
      primaryFolderPath: origin.workspacePath,
      sourceFolderPaths: [origin.workspacePath],
    },
    origin,
  );
  const input = { operationId: "prepare", name: "Empty archived set", projectContext };
  const record = executionSetSnapshotSchema.parse({
    version: 1,
    id: store.key(JSON.stringify([origin.workspacePath, input.operationId])),
    name: input.name,
    preparationName: input.name,
    revision: 4,
    requestId: input.operationId,
    fingerprint: store.key(JSON.stringify(input)),
    origin,
    projectContext,
    status: "archived",
    repositories: [],
    sessions: [],
    createdAt: "now",
    updatedAt: "now",
  });
  const bindings: WorktreeBinding[] = [];
  const reads: unknown[] = [];
  const worktrees = {
    list: async (scope: unknown) => {
      reads.push(scope);
      return bindings;
    },
  } as unknown as IWorktreeHostService;
  await store.write(record);
  const owner = createProjectExecutionSetService({ dataDir, worktrees });
  const other = createProjectExecutionSetService({ dataDir, worktrees });
  return {
    owner,
    other,
    store,
    record,
    input,
    bindings,
    reads,
    request: { ...origin, executionSetId: record.id, expectedRevision: record.revision },
  };
}

test("an empty archived set is tombstoned, removed from queries and cannot be restored", async (t) => {
  const f = await fixture(t);
  let deleted!: (snapshot: ExecutionSetSnapshot) => void;
  const event = new Promise<ExecutionSetSnapshot>((resolve) => {
    deleted = resolve;
  });
  const subscription = f.other.onDidChange((snapshot) => {
    if (snapshot.deletedAt) deleted(snapshot);
  });
  t.after(async () => subscription.dispose());
  assert.equal((await f.owner.capabilities()).emptyDeletion, true);
  assert.equal(
    executionSetSnapshotSchema.safeParse({ ...f.record, status: "ready", deletedAt: "now" })
      .success,
    false,
  );
  await f.owner.deleteEmpty!(f.request);
  assert.ok((await f.store.read(f.record.id))?.deletedAt);
  const target = { ...f.record.origin, executionSetId: f.record.id };
  assert.equal(await f.other.get(target), null);
  assert.deepEqual(await f.other.list(f.record.origin), []);
  await f.owner.deleteEmpty!(f.request);
  await assert.rejects(f.owner.restore({ ...target, operationId: "restore" }), /deleted/);
  assert.equal(
    await f.owner.getPreparation({ ...f.record.origin, operationId: f.record.requestId }),
    null,
  );
  await assert.rejects(f.owner.prepare(f.input), /deleted/);
  // 目录 watcher 是跨 Host 的事实传播，等待事件而非用固定延时模拟同步。
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      event,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Missing deletion event")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
});

test("empty deletion rejects stale scope, revision, live plans, sessions and hidden owned bindings", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    f.owner.deleteEmpty!({ ...f.request, workspaceIdentity: "other-host" }),
    /another project/,
  );
  await assert.rejects(f.owner.deleteEmpty!({ ...f.request, expectedRevision: 3 }), /revision/);
  for (const patch of [
    { status: "ready" as const },
    { archiveSessionIds: ["old-chat"] },
    { sessions: [{ sessionId: "chat", operationId: "attach", status: "released" as const }] },
    {
      projectUpdate: {
        projectContext: f.record.projectContext,
        repositories: [],
        status: "failed" as const,
      },
    },
    {
      repositories: [
        {
          id: "b".repeat(32),
          repositoryRoot: "/fixture/repo",
          commonDirectory: "/fixture/repo/.git",
          baseRef: "HEAD",
          memberIds: [f.record.projectContext.members[0]!.memberId],
          status: "planned" as const,
        },
      ],
    },
  ]) {
    await f.store.write({ ...f.record, ...patch });
    await assert.rejects(f.owner.deleteEmpty!(f.request), /empty archived/);
  }
  await f.store.write(f.record);
  f.bindings.push({
    ownerRef: { kind: "executionSet", executionSetId: f.record.id, repositoryId: "c".repeat(32) },
  } as WorktreeBinding);
  await assert.rejects(f.owner.deleteEmpty!(f.request), /owned binding/);
  assert.equal((await f.store.read(f.record.id))?.deletedAt, undefined);
});
