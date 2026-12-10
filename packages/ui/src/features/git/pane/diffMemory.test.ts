import assert from "node:assert/strict";
import test from "node:test";
import { trimGitPaneDiffs } from "./diffMemory.js";
import { getCountedFileChangeFindState } from "./fileChangeFindSearch.js";

test("expanded diff and loading rows survive byte and entry eviction", () => {
  const entry = (size: number, loading = false) => ({
    revision: 1,
    loading,
    diff: {
      path: "x",
      availability: "patch" as const,
      patch: "a".repeat(size),
      beforeContent: null,
      afterContent: null,
      summary: null,
    },
  });
  const entries = { old: entry(2), active: entry(50), pending: entry(10, true), newest: entry(4) };
  assert.deepEqual(Object.keys(trimGitPaneDiffs(entries, "active", 1, 8)), [
    "active",
    "pending",
    "newest",
  ]);
  assert.deepEqual(Object.keys(trimGitPaneDiffs(entries, null, 1, 0)), ["pending"]);
});

test("retains the navigation index across files without allocating individual matches", () => {
  assert.deepEqual(
    getCountedFileChangeFindState(
      [
        { path: "a", count: 2000000 },
        { path: "b", count: 2 },
      ],
      2000001,
    ),
    {
      total: 2000002,
      activeMatch: { path: "b", globalIndex: 2000001, matchIndexInFile: 1 },
      currentIndex: 2000001,
    },
  );
});
