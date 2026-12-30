import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { checkGoalRevision } from "../src/goal-revision.ts";
import { inspectSources } from "../scripts/goal-sources.mjs";

test("guarded state space includes successful completion and rejects stale delivery", () => {
  const result = checkGoalRevision("guarded");
  assert.equal(result.counterexample, null);
  assert.equal(result.exhausted, true);
  assert.ok(result.accepted > 0);
  assert.ok(result.rejectedStale > 0);
});

test("removing only the version guard finds the shortest stale completion before node deduplication", () => {
  const run = checkGoalRevision("withoutRevision");
  assert.deepEqual(checkGoalRevision("withoutRevision"), run);
  assert.equal(run.exhausted, false);
  const steps = run.counterexample;
  assert.deepEqual(
    steps.map((step) => step.event),
    ["goalVerifyStart", "pauseGoal", "resumeGoal", "goalVerifyPass"],
  );
  assert.deepEqual(
    steps.map((step) => step.after.status),
    ["active", "paused", "active", "complete"],
  );
  assert.equal(steps.at(-1).before.pendingRevision, 0);
  assert.equal(steps.at(-1).before.revision, 2);
});

test("source links remain current across line endings and reject a changed SQL guard", async () => {
  const current = await inspectSources();
  assert.ok(current.length > 0 && current.every((link) => link.current && link.line > 0));
  const modified = await inspectSources(async (url) =>
    (await readFile(url, "utf8"))
      .replace(/\r?\n/g, "\r\n")
      .replace('predicate.push("state_revision = ?")', 'predicate.push("1 = 1")'),
  );
  assert.deepEqual(
    modified.filter((link) => !link.current).map((link) => link.id),
    ["status"],
  );
  const missing = await inspectSources(async () => "");
  assert.ok(missing.every((link) => !link.current));
});
