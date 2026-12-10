import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeTaskMeta } from "@lcode/shared";
import {
  getProjectReviewReason,
  summarizeProjectSessions,
  type ProjectSessionBucket,
} from "./projectManagementInventory.js";

const origin = { workspacePath: "/fixture/checkout" };
const combinationId = "project-combination:fixture";
const task = (taskId: string, updatedAt: number, identifier?: string): LCodeTaskMeta =>
  ({ ...origin, taskId, updatedAt, projectCombinationId: identifier }) as LCodeTaskMeta;
const bucket = (items: LCodeTaskMeta[], total = items.length): ProjectSessionBucket => ({
  items,
  total,
  hasMore: total > items.length,
});

test("project activity uses archived and pinned facts without taking another project or host's sessions", () => {
  const buckets = [
    bucket([
      task("base", 80),
      task("combination", 90, combinationId),
      { ...task("remote", 200), workspaceIdentity: "separate-host" },
    ]),
    bucket([task("archived", 100), task("combination", 90, combinationId)]),
    bucket([]),
  ];
  assert.deepEqual(summarizeProjectSessions(buckets, origin), {
    count: 2,
    lastActiveAt: 100,
    hasRunning: false,
  });
  assert.deepEqual(summarizeProjectSessions(buckets, origin, combinationId), {
    count: 1,
    lastActiveAt: 90,
    hasRunning: false,
  });
});

test("incomplete reads retain unknown counts while complete empty inventories can report zero", () => {
  assert.deepEqual(summarizeProjectSessions([bucket([], 100)], origin), {
    count: null,
    lastActiveAt: null,
    hasRunning: false,
  });
  assert.deepEqual(summarizeProjectSessions([bucket([]), bucket([]), bucket([])], origin), {
    count: 0,
    lastActiveAt: null,
    hasRunning: false,
  });
});

test("review excludes archived projects and projects with observed running tasks", () => {
  const summary = summarizeProjectSessions(
    [bucket([{ ...task("running", 10), status: "running" }], 100)],
    origin,
  );
  assert.deepEqual(summary, { count: null, lastActiveAt: null, hasRunning: true });
  assert.equal(getProjectReviewReason("active", true, true, summary, 100), undefined);
  assert.equal(getProjectReviewReason("archived", true, false, null, 100), undefined);
  assert.equal(getProjectReviewReason("active", true, false, summary, 100), undefined);
  assert.equal(getProjectReviewReason("hidden", true, false, null, 100), "missing");
  assert.equal(getProjectReviewReason("active", false, false, summary, 100), undefined);
  assert.equal(
    getProjectReviewReason(
      "active",
      false,
      false,
      { count: 1, lastActiveAt: 50, hasRunning: false },
      100 * 24 * 60 * 60 * 1000,
    ),
    "idle",
  );
});
