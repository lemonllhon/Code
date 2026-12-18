import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeTaskMeta } from "@lcode/shared";
import { buildGroupedTaskViewFromSessions } from "../model/buildGroupedTaskViewFromSessions.js";
import { mergeTaskMetaCandidates } from "../model/lcodeTaskMetaMerge.js";
import { mergeWorkspaceTaskListItemsWithOptimistic } from "./workspaceTaskListOptimisticOverlay.js";
import { areTaskListItemsEquivalent } from "./workspaceTaskListRefreshSignatures.js";

const task: LCodeTaskMeta = {
  workspacePath: "/project",
  taskId: "chat",
  traceId: "trace",
  title: "Session",
  mode: "edit",
  createdAt: 1,
  updatedAt: 2,
};

test("a lock-only index update invalidates the displayed project group", () => {
  assert.equal(areTaskListItemsEquivalent([task], [{ ...task, locked: true }]), false);
  assert.equal(areTaskListItemsEquivalent([task], [{ ...task, locked: false }]), true);
});

test("a later optimistic session title neither clears nor reinstates an index lock across identities", () => {
  const local = { ...task, locked: true };
  const remote = { ...task, workspaceIdentity: "remote-owner" };
  const merged = mergeWorkspaceTaskListItemsWithOptimistic({
    items: [local, remote],
    optimisticTasks: [
      { ...task, title: "Later local title", updatedAt: 10 },
      { ...remote, title: "Later remote title", updatedAt: 10, locked: true },
    ],
    activeTaskId: task.taskId,
    sortBy: "updated",
    visibleLimit: null,
  });
  assert.deepEqual(merged.map((row) => [row.title, row.locked === true]).sort(), [
    ["Later local title", true],
    ["Later remote title", false],
  ]);
});

test("header metadata keeps the last index lock even when the session title is newer", () => {
  for (const indexedLock of [true, false, undefined]) {
    const session = { ...task, title: "New title", updatedAt: 10, locked: !indexedLock };
    const meta = mergeTaskMetaCandidates(session, { ...task, locked: indexedLock });
    assert.equal(meta?.title, session.title);
    assert.equal(meta?.locked === true, indexedLock === true);
  }
});

test("grouped rows take Controller lock changes over cached membership, not from raw session summaries", () => {
  const local = { ...task, locked: true };
  const remote = { ...task, workspaceIdentity: "remote", locked: false };
  const base = {
    structure: { groups: [], members: [], topLevelOrders: [] },
    taskIndexItems: [local, remote],
    pinnedIds: new Set<string>(),
    archivedIds: new Set<string>(),
  };
  const session = { ...local, title: "Updated session title", updatedAt: 10 };
  const controllerRow = { sourceAvailability: "online", liveStatus: "idle" } as const;
  const rows = (view: ReturnType<typeof buildGroupedTaskViewFromSessions>) =>
    view.nodes
      .flatMap((node) => (node.type === "task" ? [[node.task.title, node.task.locked]] : []))
      .sort();
  assert.deepEqual(
    rows(
      buildGroupedTaskViewFromSessions({
        ...base,
        sessions: [{ ...session, locked: false }],
      }),
    ),
    [
      ["Session", false],
      ["Updated session title", true],
    ],
  );
  assert.deepEqual(
    rows(
      buildGroupedTaskViewFromSessions({
        ...base,
        controllerItems: [
          { ...task, ...controllerRow, title: "Local", locked: false },
          { ...remote, ...controllerRow, title: "Remote", locked: true },
        ],
      }),
    ),
    [
      ["Local", false],
      ["Remote", true],
    ],
  );
  assert.deepEqual(
    rows(
      buildGroupedTaskViewFromSessions({
        ...base,
        controllerItems: [{ ...task, ...controllerRow, title: "Live title without a lock field" }],
      }),
    ),
    [
      ["Live title without a lock field", true],
      ["Session", false],
    ],
  );
});
