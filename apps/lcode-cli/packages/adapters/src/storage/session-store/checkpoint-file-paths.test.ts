import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createSqliteSessionStore } from "./sqlite-session-store.js";

test("migration 0028 checkpoint_file_paths persists batch entries, overwrites, and ignores malformed JSON rows", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lcode-checkpoint-file-paths-"));
  const dbPath = join(dir, "sessions.db");
  const store = createSqliteSessionStore({ dbPath });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 批量写入多条条目（含空路径数组与多路径数组），覆盖超过单批 500 阈值的数据量。
  const bulkEntries = Array.from({ length: 520 }, (_, index) => ({
    snapshotRef: `artifact://session/bulk-${index}.json`,
    paths: index === 0 ? [] : [`src/file-${index}.ts`],
  }));
  await store.writeCheckpointFilePaths({ entries: bulkEntries });

  const queried = await store.readCheckpointFilePaths({
    snapshotRefs: [
      "artifact://session/bulk-0.json",
      "artifact://session/bulk-519.json",
      "artifact://session/missing.json",
      "artifact://session/bulk-519.json",
    ],
  });
  assert.equal(queried.size, 2);
  assert.deepEqual(queried.get("artifact://session/bulk-0.json"), []);
  assert.deepEqual(queried.get("artifact://session/bulk-519.json"), ["src/file-519.ts"]);
  assert.equal(queried.has("artifact://session/missing.json"), false);

  // 幂等 upsert 允许覆盖已有记录。
  await store.writeCheckpointFilePaths({
    entries: [{ snapshotRef: "artifact://session/bulk-0.json", paths: ["a.ts", "b.ts"] }],
  });
  const overwritten = await store.readCheckpointFilePaths({
    snapshotRefs: ["artifact://session/bulk-0.json"],
  });
  assert.deepEqual(overwritten.get("artifact://session/bulk-0.json"), ["a.ts", "b.ts"]);

  // 人为写入损坏 JSON 与非法结构行，读取时应按未命中忽略而不抛错。
  const rawDb = new DatabaseSync(dbPath);
  try {
    rawDb
      .prepare(
        "insert or replace into checkpoint_file_paths (snapshot_ref, paths_json) values (?, ?)",
      )
      .run("artifact://session/corrupt.json", "{not-json");
    rawDb
      .prepare(
        "insert or replace into checkpoint_file_paths (snapshot_ref, paths_json) values (?, ?)",
      )
      .run("artifact://session/non-string.json", JSON.stringify([123, "ok.ts"]));
  } finally {
    rawDb.close();
  }

  const afterCorrupt = await store.readCheckpointFilePaths({
    snapshotRefs: [
      "artifact://session/corrupt.json",
      "artifact://session/non-string.json",
      "artifact://session/bulk-0.json",
    ],
  });
  assert.equal(afterCorrupt.has("artifact://session/corrupt.json"), false);
  assert.equal(afterCorrupt.has("artifact://session/non-string.json"), false);
  assert.deepEqual(afterCorrupt.get("artifact://session/bulk-0.json"), ["a.ts", "b.ts"]);
});
