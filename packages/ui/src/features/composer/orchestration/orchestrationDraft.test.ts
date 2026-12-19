import test from "node:test";
import assert from "node:assert/strict";
import type { TaskOrchestration, OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import {
  editTask,
  moveTask,
  removeTask,
  scopeKey,
  acceptDraft,
  promoteDraft,
  saveDraft,
  readDraft,
  resetDraft,
  importOrchestrationDraft,
} from "./orchestrationDraft.js";

const task = (id: string): OrchestrationTask => ({ id, task: id, kind: "agent", role: "backend" });
const plan: TaskOrchestration = { mode: "steps", stages: [[task("api")], [task("review")]] };

test("insert, fan out, split and move tasks without changing the original snapshot", () => {
  const extended = editTask(plan, task("ui"), 0, true);
  assert.deepEqual(
    extended.stages[0]?.map((t) => t.id),
    ["api", "ui"],
  );
  assert.deepEqual(
    moveTask(extended, "ui", "split").stages.map((s) => s.length),
    [1, 1, 1],
  );
  const first = editTask(extended, { ...task("plan"), kind: "main", role: undefined }, 0);
  const moved = moveTask(first, "review", "up");
  assert.deepEqual(
    moved.stages.map((s) => s.map((t) => t.id)),
    [["plan"], ["review"], ["api", "ui"]],
  );
  const edited = editTask(moved, { ...task("ui"), task: "UI change" }, 0);
  assert.equal(edited.stages[2]?.[1]?.task, "UI change");
  assert.deepEqual(
    removeTask(edited, "review").stages.map((s) => s.length),
    [1, 2],
  );
  assert.deepEqual(
    plan.stages.map((s) => s.length),
    [1, 1],
  );
});

test("draft isolation, hidden edits, stale ACK and first-message promotion", () => {
  const key = scopeKey("/w", " host-a ", "new");
  assert.equal(key, scopeKey("/other", "host-a", "new"));
  assert.notEqual(key, scopeKey("/w", "host-b", "new"));
  importOrchestrationDraft("/w", "host-a", "new", plan);
  assert.equal(readDraft(key).enabled, true);
  const oldPlan = readDraft(key).plan;
  saveDraft(key, { ...readDraft(key), enabled: false });
  acceptDraft(key, undefined);
  assert.equal(readDraft(key).plan, oldPlan);
  saveDraft(key, { ...readDraft(key), enabled: true, plan: editTask(plan, task("docs"), 2) });
  acceptDraft(key, oldPlan);
  const next = readDraft(key).plan;
  assert.equal(next.stages.length, 3);
  promoteDraft("/w", "host-a", "new", "real");
  acceptDraft(key, next);
  assert.equal(readDraft(key).enabled, false);
  const promoted = readDraft(scopeKey("/w", "host-a", "real"));
  assert.equal(promoted.enabled, true);
  assert.deepEqual(promoted.plan.stages, []);
  assert.equal(readDraft(scopeKey("/w", "host-b", "real")).enabled, false);
});

test("new task clears the unsent scope while keeping existing sessions", () => {
  const key = scopeKey("/w", undefined, "new");
  importOrchestrationDraft("/w", undefined, "new", plan);
  importOrchestrationDraft("/w", undefined, "active", plan);
  resetDraft(key);
  assert.equal(readDraft(key).enabled, false);
  assert.deepEqual(readDraft(key).plan.stages, []);
  assert.deepEqual(readDraft(scopeKey("/w", undefined, "active")).plan, plan);
});
