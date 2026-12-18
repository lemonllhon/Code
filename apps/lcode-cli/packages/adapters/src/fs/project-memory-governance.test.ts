import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NodeProjectMemory } from "./project-memory.js";

function sha(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

test("U05 governance isolates rejected entries by workspaceKey, enforces lock protection, and safely undoes consolidation", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-mem-gov-"));
  const rootDir = join(base, "memory");
  t.after(async () => {
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  const pm = new NodeProjectMemory();
  await pm.registerRoot(rootDir);

  // 1) Scoped rejected ledger isolation across workspaceKey A vs B
  await pm.governance.addRejected({
    rootDir,
    workspaceKey: "sha256:" + "a".repeat(64),
    text: "Always upload logs to bucket alpha",
  });
  await pm.governance.addRejected({
    rootDir,
    workspaceKey: "sha256:" + "b".repeat(64),
    text: "Always upload logs to bucket beta",
  });
  const scopeA = await pm.governance.read({ rootDir, workspaceKey: "sha256:" + "a".repeat(64) });
  const scopeB = await pm.governance.read({ rootDir, workspaceKey: "sha256:" + "b".repeat(64) });
  assert.deepEqual(
    scopeA.rejected.map((r) => r.text),
    ["Always upload logs to bucket alpha"],
  );
  assert.deepEqual(
    scopeB.rejected.map((r) => r.text),
    ["Always upload logs to bucket beta"],
  );

  // 2) Create initial memory files via maintain
  await pm.maintain({
    rootDir,
    fileName: "MEMORY.md",
    action: "write",
    content: "# Memory\n- [keep.md](keep.md)\n- [retire.md](retire.md)\n",
    expectedHash: null,
    links: [],
  });
  await pm.maintain({
    rootDir,
    fileName: "keep.md",
    action: "write",
    content: "original keep content\n",
    expectedHash: null,
    links: [],
  });
  await pm.maintain({
    rootDir,
    fileName: "retire.md",
    action: "write",
    content: "original retire content\n",
    expectedHash: null,
    links: [],
  });

  // 3) Locking keep.md prevents maintain write and retire_invalid
  await pm.governance.setLocked({ rootDir, fileName: "keep.md", locked: true });
  await assert.rejects(
    () =>
      pm.maintain({
        rootDir,
        fileName: "keep.md",
        action: "write",
        content: "attempted overwrite\n",
        expectedHash: sha("original keep content\n"),
        links: [],
      }),
    /locked/i,
  );
  await assert.rejects(
    () =>
      pm.maintain({
        rootDir,
        fileName: "keep.md",
        action: "retire_invalid",
        expectedHash: sha("original keep content\n"),
        indexHash: sha("# Memory\n- [keep.md](keep.md)\n- [retire.md](retire.md)\n"),
        reason: "stale",
      }),
    /locked/i,
  );

  // Unlock keep.md and run a multi-op consolidation batch sharing a turnId
  await pm.governance.setLocked({ rootDir, fileName: "keep.md", locked: false });
  const batchOpts = {
    trace: { traceId: "trace-consolidate-1" as never, turnId: "turn-consolidate-1" as never },
  };
  await pm.maintain(
    {
      rootDir,
      fileName: "keep.md",
      action: "write",
      content: "consolidated keep content\n",
      expectedHash: sha("original keep content\n"),
      links: [],
    },
    batchOpts,
  );
  await pm.maintain(
    {
      rootDir,
      fileName: "created.md",
      action: "write",
      content: "new consolidated note\n",
      expectedHash: null,
      links: [],
    },
    batchOpts,
  );
  await pm.maintain(
    {
      rootDir,
      fileName: "retire.md",
      action: "retire_invalid",
      expectedHash: sha("original retire content\n"),
      indexHash: sha("# Memory\n- [keep.md](keep.md)\n- [retire.md](retire.md)\n"),
      reason: "superseded",
    },
    batchOpts,
  );

  // User manually edits keep.md after consolidation -> undo must preserve keep.md while reverting created.md and retire.md
  await writeFile(join(rootDir, "keep.md"), "user manual edit after consolidation\n", "utf8");

  const undo = await pm.governance.undoLastConsolidation({ rootDir });
  assert.equal(undo.undoneCount, 2);
  assert.equal(undo.skippedCount, 1);
  assert.deepEqual(undo.skippedFiles, [
    { fileName: "keep.md", reason: "modified_after_consolidation" },
  ]);
  assert.equal(
    await readFile(join(rootDir, "keep.md"), "utf8"),
    "user manual edit after consolidation\n",
  );
  assert.equal(await readFile(join(rootDir, "retire.md"), "utf8"), "original retire content\n");
  await assert.rejects(() => readFile(join(rootDir, "created.md"), "utf8"), /ENOENT/);
});
