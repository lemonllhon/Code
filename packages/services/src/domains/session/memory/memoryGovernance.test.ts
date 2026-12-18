import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  readWorkspaceMemoryGovernance,
  rejectWorkspaceMemoryEntry,
  removeWorkspaceRejectedMemory,
  setWorkspaceMemoryFileLocked,
  undoWorkspaceLastConsolidation,
} from "./memoryGovernance.js";

function sha(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

test("memoryGovernance service reads real 7d/30d recall effects, toggles lock, manages rejected ledger, and undoes consolidation", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "lcode-svc-mem-gov-"));
  const memoryRoot = join(base, "memory");
  const stateDir = join(base, "memory-state");
  await mkdir(memoryRoot, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  t.after(async () => {
    await rm(base, { recursive: true, force: true, maxRetries: 5 });
  });

  await writeFile(join(memoryRoot, "prefs.md"), "updated by consolidation\n", "utf8");
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;
  await writeFile(
    join(stateDir, "effects.json"),
    JSON.stringify({
      schemaVersion: 1,
      turns: [
        {
          observedAt: now - 2 * dayMs,
          verification: "passed",
          entries: [{ fileName: "prefs.md" }],
        },
        {
          observedAt: now - 14 * dayMs,
          verification: "unknown",
          entries: [{ fileName: "prefs.md" }],
        },
      ],
      feedback: [{ feedback: "relevant", recordedAt: now - 1 * dayMs }],
    }),
    "utf8",
  );
  await writeFile(
    join(stateDir, "governance.json"),
    JSON.stringify({
      schemaVersion: 1,
      lockedFiles: [],
      rejected: [],
      lastConsolidation: {
        id: "batch-1",
        createdAt: now - 1000,
        summary: "Merged prefs",
        operations: [
          {
            kind: "modified",
            fileName: "prefs.md",
            beforeHash: sha("original prefs\n"),
            afterHash: sha("updated by consolidation\n"),
            beforeContent: "original prefs\n",
          },
        ],
      },
    }),
    "utf8",
  );

  // Lock & verify snapshot
  await setWorkspaceMemoryFileLocked(memoryRoot, "prefs.md", true);
  const added = await rejectWorkspaceMemoryEntry(memoryRoot, {
    text: "Never suggest tabs",
    fileName: "prefs.md",
  });
  assert.equal(added.rejected.length, 1);

  const snap = await readWorkspaceMemoryGovernance(memoryRoot, undefined, now);
  assert.deepEqual(snap.lockedFiles, ["prefs.md"]);
  assert.equal(snap.rejected.length, 1);
  assert.equal(snap.lastConsolidation?.operationCount, 1);
  assert.equal(snap.recall.recallTurns7d, 1);
  assert.equal(snap.recall.recallTurns30d, 2);
  assert.equal(snap.recall.verifiedPassed7d, 1);
  assert.equal(snap.recall.feedbackRelevant30d, 1);
  assert.equal(snap.recall.perFile["prefs.md"]?.recalls7d, 1);
  assert.equal(snap.recall.perFile["prefs.md"]?.recalls30d, 2);

  // Remove rejected entry
  const removed = await removeWorkspaceRejectedMemory(memoryRoot, added.rejected[0]!.id);
  assert.equal(removed.rejected.length, 0);

  // Unlock and undo consolidation
  await setWorkspaceMemoryFileLocked(memoryRoot, "prefs.md", false);
  const undo = await undoWorkspaceLastConsolidation(memoryRoot);
  assert.equal(undo.undoneCount, 1);
  assert.equal(undo.skippedCount, 0);
  assert.equal(await readFile(join(memoryRoot, "prefs.md"), "utf8"), "original prefs\n");
});
