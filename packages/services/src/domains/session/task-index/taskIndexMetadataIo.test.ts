import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import test from "node:test";
import { TaskIndexRepo } from "./taskIndexRepo.js";

for (const size of [1024, 200_000]) {
  test(`metadata IO with ${size} ASCII bytes`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "lcode-task-io-"));
    const path = join(dir, "tasks.sqlite");
    const repo = new TaskIndexRepo(path);
    t.after(async () => {
      repo.close();
      await rm(dir, { recursive: true, force: true });
    });
    const meta = {
      workspacePath: "/synthetic",
      taskId: "id",
      title: "fixture",
      traceId: "trace",
      mode: "edit" as const,
      createdAt: 1,
      updatedAt: 1,
    };
    const query = { kind: "active" as const, sortBy: "updated" as const, workspaceScopes: [meta] };
    const body = "x".repeat(size - 6) + "needle";
    let read = 0;
    let bound = 0;
    const proto = StatementSync.prototype;
    const { get, all, run } = proto;
    function countRow(row?: Record<string, unknown>) {
      if (typeof row?.searchable_text === "string") read += Buffer.byteLength(row.searchable_text);
    }
    // node:test mocks retain every result/argument; do not retain measured bodies in the probe.
    t.after(() => {
      Object.assign(proto, { get, all, run });
    });
    proto.get = new Proxy(get, {
      apply(target, receiver, args) {
        const row = Reflect.apply(target, receiver, args);
        countRow(row);
        return row;
      },
    });
    proto.all = new Proxy(all, {
      apply(target, receiver, args) {
        const rows = Reflect.apply(target, receiver, args);
        rows.forEach(countRow);
        return rows;
      },
    });
    proto.run = new Proxy(run, {
      apply(target, receiver, args) {
        const params: unknown = args[0];
        if (
          params &&
          typeof params === "object" &&
          "searchable_text" in params &&
          typeof params.searchable_text === "string"
        )
          bound += Buffer.byteLength(params.searchable_text);
        return Reflect.apply(target, receiver, args);
      },
    });
    await repo.syncTaskMeta({ meta, searchableText: body });
    assert.equal(bound, size);
    const db = new DatabaseSync(path);
    try {
      db.exec(
        "CREATE TABLE observed(n); CREATE TRIGGER observe_body AFTER UPDATE OF searchable_text ON tasks BEGIN INSERT INTO observed VALUES(1); END",
      );
      read = bound = 0;
      const start = performance.now();
      await repo.syncTaskMeta({ meta });
      const firstMs = performance.now() - start;
      const repeats = process.env.LCODE_TASK_IO_BENCH === "1" ? 100 : 1;
      const warmStart = performance.now();
      for (let i = 0; i < repeats; i++) {
        await repo.updateTaskState({ ...meta, patch: { pinned: false, updatedAt: i + 2 } });
        await repo.applyAgentPatch({ ...meta, patch: { title: "fixture" } });
      }
      const warmMs = performance.now() - warmStart;
      const writes = db.prepare("SELECT count(*) AS n FROM observed").get()?.n;
      if (repeats > 1) {
        globalThis.gc?.();
        t.diagnostic(
          JSON.stringify({
            size,
            repeats,
            firstMs,
            warmMs,
            read,
            bound,
            writes,
            maxRssKiB: process.resourceUsage().maxRSS,
            heapUsed: process.memoryUsage().heapUsed,
          }),
        );
      }
      assert.deepEqual({ read, bound, writes }, { read: 0, bound: 0, writes: 0 });
      const list = await repo.queryTaskList(query);
      assert.equal(list.items[0]?.readingExcerpt?.text, body.slice(0, 640));
      assert.equal(list.items[0]?.searchSnippet, undefined);
      assert.ok(read <= 640);
      read = 0;
      const search = await repo.queryTaskList({ ...query, search: "needle" });
      assert.equal(search.total, 1);
      assert.match(search.items[0]!.searchSnippet!, /needle/);
      assert.equal(read, size);
      const titleHit = await repo.queryTaskList({ ...query, search: "fixture" });
      assert.ok(titleHit.items[0]?.searchSnippet?.startsWith("xxxxx"));
      const target = { ...meta, workspacePath: "/origin" };
      assert.equal(
        await repo.reconcileWorktreeTaskScope({
          taskId: meta.taskId,
          workspace: {
            ...meta,
            originWorkspacePath: target.workspacePath,
            executionBindingId: "worktree",
          },
        }),
        true,
      );
      assert.equal(await repo.getTaskMeta(meta), null);
      const migrated = await repo.queryTaskList({
        ...query,
        workspaceScopes: [target],
        search: "needle",
      });
      assert.match(migrated.items[0]!.searchSnippet!, /needle/);
      await repo.seedTaskMetaIfMissing(meta);
      assert.equal(
        db
          .prepare("SELECT searchable_text FROM tasks WHERE workspace_key = ? AND task_id = ?")
          .get(meta.workspacePath, meta.taskId)?.searchable_text,
        "",
      );
      await repo.syncTaskMeta({ meta, searchableText: "z".repeat(200_000) + "outside" });
      assert.equal((await repo.queryTaskList({ ...query, search: "outside" })).total, 0);
      await repo.syncTaskMeta({ meta, searchableText: "" });
      assert.equal((await repo.getTaskMeta(meta))?.readingExcerpt, undefined);
    } finally {
      db.close();
    }
  });
}
