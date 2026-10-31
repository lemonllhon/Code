import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createSqliteSessionStore } from "@lcode/adapters";
import { AgentRuntime } from "@lcode/core";
const createSelectionSideConversation = AgentRuntime.prototype.createSelectionSideConversation;

// 合成大历史，既不读取真实用户数据库，也不调用模型；比较同一 core 创建路径的两种存储表示。
const store = createSqliteSessionStore({ dbPath: ":memory:" });
const db = store.db;
try {
  await store.createSession({
    id: "parent",
    projectID: "fixture",
    slug: "fixture",
    directory: "/fixture",
    path: "/fixture",
    title: "Fixture",
    version: "test",
  });
  const messages = db.prepare(
    "insert into message(id,session_id,time_created,time_updated,data,sequence) values (?,'parent',1,1,?,?)",
  );
  const parts = db.prepare(
    "insert into part(id,message_id,session_id,time_created,time_updated,data,sequence) values (?,?,'parent',1,1,?,?)",
  );
  db.exec("begin immediate");
  for (let i = 0; i < 1500; i++) {
    messages.run(
      `msg-${i}`,
      JSON.stringify({ role: "user", agent: "fixture", time: { created: 1 } }),
      i,
    );
    for (let j = 0; j < 4; j++)
      parts.run(
        `part-${i}-${j}`,
        `msg-${i}`,
        JSON.stringify({ type: "text", text: `synthetic-${i}-${j}:` + "x".repeat(2200) }),
        j,
      );
  }
  db.exec("commit");
  const seedBytes = db
    .prepare("select sum(length(cast(data as blob))) n from part where session_id='parent'")
    .get().n;
  const physical = new Proxy(store, {
    get(target, key) {
      if (key === "captureSelectionSideContext") return undefined;
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const runtime = (sessionStore) => ({
    sessionStore,
    sessionId: "parent",
    config: { mode: "agent", agentName: "fixture" },
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    rootTraceContext: { traceId: "fixture" },
    getSessionModelSelection: () => undefined,
  });
  const sample = async (shared, count) => {
    const durations = [];
    let physicalChildBytes = 0;
    for (let i = 0; i < count; i++) {
      const start = performance.now();
      const result = await createSelectionSideConversation.call(
        runtime(shared ? store : physical),
        { sourceCommandId: `${shared ? "snapshot" : "physical"}-${i}` },
      );
      const loaded = await store.messages({ sessionID: result.forkedSessionId });
      assert.equal(loaded.length, 1501);
      durations.push(performance.now() - start);
      physicalChildBytes = Number(
        db
          .prepare(
            "select coalesce(sum(length(cast(data as blob))),0) n from part where session_id=?",
          )
          .get(result.forkedSessionId).n,
      );
      db.prepare("delete from session where id=?").run(result.forkedSessionId);
    }
    durations.sort((a, b) => a - b);
    return {
      p50Ms: +durations[Math.floor(count * 0.5)].toFixed(2),
      p95Ms: +durations[Math.ceil(count * 0.95) - 1].toFixed(2),
      maxMs: +durations.at(-1).toFixed(2),
      physicalChildBytes,
    };
  };
  const residency = async (shared, counts) => {
    const groups = [];
    for (const count of counts) {
      const retained = [];
      const ids = [];
      const start = performance.now();
      for (let i = 0; i < count; i++) {
        const result = await createSelectionSideConversation.call(
          runtime(shared ? store : physical),
          {
            sourceCommandId: `resident-${shared}-${count}-${i}`,
          },
        );
        ids.push(result.forkedSessionId);
        retained.push(await store.messages({ sessionID: result.forkedSessionId }));
      }
      const durationMs = +(performance.now() - start).toFixed(2);
      globalThis.gc?.();
      const memory = process.memoryUsage();
      groups.push({
        count,
        durationMs,
        retainedHeapUsedBytes: memory.heapUsed,
        rssBytes: memory.rss,
        physicalPartBytes: Number(
          db
            .prepare(
              "select coalesce(sum(length(cast(data as blob))),0) n from part where session_id in (select value from json_each(?))",
            )
            .get(JSON.stringify(ids)).n,
        ),
      });
      assert.equal(retained.length, count);
      for (const id of ids) db.prepare("delete from session where id=?").run(id);
      retained.length = 0;
      globalThis.gc?.();
    }
    return groups;
  };
  const residentArg = process.argv.indexOf("--resident");
  if (residentArg >= 0) {
    console.log(
      JSON.stringify(
        (
          await residency(process.argv[residentArg + 1] === "shared", [
            Number(process.argv[residentArg + 2]),
          ])
        )[0],
      ),
    );
  } else {
    const before = await sample(false, 30);
    const firstStart = performance.now();
    const prepared = await store.captureSelectionSideContext({ sessionID: "parent" });
    const firstPrepareMs = +(performance.now() - firstStart).toFixed(2);
    const after = await sample(true, 30);
    const isolatedResidency = (shared) =>
      [1, 5, 10].map((count) => {
        // 独立进程避免前面物理复制的 SQLite 高水位和 JS heap 污染共享方案的内存比较。
        const child = spawnSync(
          process.execPath,
          [
            "--expose-gc",
            "--import",
            "tsx",
            fileURLToPath(import.meta.url),
            "--resident",
            shared ? "shared" : "physical",
            String(count),
          ],
          { encoding: "utf8", windowsHide: true },
        );
        if (child.status !== 0) throw new Error(child.stderr || "Residency benchmark failed");
        return JSON.parse(child.stdout.trim());
      });
    const physicalResidency = isolatedResidency(false);
    const sharedResidency = isolatedResidency(true);
    const reuse = await store.captureSelectionSideContext({ sessionID: "parent" });
    assert.equal(reuse.loadedDataBytes, 0);
    assert.equal(reuse.snapshotId, prepared.snapshotId);
    console.log(
      JSON.stringify({
        scope:
          "core creation + complete history read; excludes runtime/plugin initialization and network",
        node: process.version,
        samples: 30,
        messages: 1500,
        parts: 6000,
        seedBytes,
        firstPrepareMs,
        before,
        after,
        p95ReductionPercent: +((1 - after.p95Ms / before.p95Ms) * 100).toFixed(1),
        reusedContextReadBytes: reuse.loadedDataBytes,
        residencyScope:
          "isolated process per representation/count, logical transcripts retained, includes shared cache; excludes actual Agent/model hydration; absolute heapUsed and RSS are separately reported, not allocation peaks",
        physicalResidency,
        sharedResidency,
      }),
    );
  }
} finally {
  store.close();
}
