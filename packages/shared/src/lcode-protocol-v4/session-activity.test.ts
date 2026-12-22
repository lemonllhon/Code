import assert from "node:assert/strict";
import test from "node:test";
import { sessionActivitySummarySchema } from "./session-activity.js";

test("waiting activity accepts old snapshots and only bounded, paired counts", () => {
  const activity = { phase: "waitingForModel", startedAt: 1 };
  assert.deepEqual(sessionActivitySummarySchema.parse(activity), activity);
  const next = {
    ...activity,
    waitStage: "streaming",
    waitWork: {
      changedFiles: 1,
      additions: 2,
      deletions: 0,
      outlines: 1,
      comparedEdits: 1,
      newDiagnostics: 0,
      memoryMatches: 2,
      historyMatches: 1,
    },
  };
  assert.deepEqual(sessionActivitySummarySchema.parse(next), next);
  for (const waitWork of [
    {},
    { path: "raw" },
    { memoryMatches: 1, secret: "x" },
    { changedFiles: 0 },
    { changedFiles: 1, additions: 2 },
    { additions: 2, deletions: 3 },
    { comparedEdits: 1 },
    { newDiagnostics: 1 },
    { outlines: -1 },
    { historyMatches: 1.5 },
    { changedFiles: 2 ** 53 },
  ]) {
    assert.equal(sessionActivitySummarySchema.safeParse({ ...activity, waitWork }).success, false);
  }
  assert.equal(
    sessionActivitySummarySchema.safeParse({ ...next, waitStage: "invented" }).success,
    false,
  );
  assert.equal(
    sessionActivitySummarySchema.safeParse({ ...next, phase: "compacting" }).success,
    false,
  );
});
