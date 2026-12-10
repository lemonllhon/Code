import assert from "node:assert/strict";
import test from "node:test";
import { sessionSummarySchema, type SessionSummary } from "@lcode/shared/lcode-protocol-v4";
import { mapSessionSummaryToTaskMeta } from "@/features/conversation/transport/mapSessionSummaryToTaskMeta.js";
import { mergeTaskIndexRowsWithSessions } from "@/features/conversation/transport/buildTaskListResultFromSessions.js";

const summary: SessionSummary = {
  sessionId: "task",
  workspaceId: "origin",
  title: "Task",
  phase: "completedSuccess",
  sessionEnded: true,
  hasBackgroundWork: false,
  createdAt: 1,
  lastActivityAt: 2,
  executionBindingId: "binding",
  parentSessionId: "parent",
};
const scope = { workspacePath: "C:/project", workspaceIdentity: "origin" };

test("actual worktree metadata and fork lineage reach sidebar rows in the original project", () => {
  const session = mapSessionSummaryToTaskMeta(summary, scope);
  const stored = { ...session, executionBindingId: undefined, forkedFromTaskId: undefined };
  const [row] = mergeTaskIndexRowsWithSessions({ taskIndexItems: [stored], sessions: [session] });
  assert.equal(row?.executionBindingId, "binding");
  assert.equal(row?.forkedFromTaskId, "parent");
  assert.equal(row?.workspacePath, scope.workspacePath);
});

test("local summaries clear stale worktree markers; a different identity cannot update the row", () => {
  const stored = mapSessionSummaryToTaskMeta(summary, scope);
  const local = mapSessionSummaryToTaskMeta(
    { ...summary, executionBindingId: undefined },
    { ...scope, previous: stored },
  );
  assert.equal(
    mergeTaskIndexRowsWithSessions({ taskIndexItems: [stored], sessions: [local] })[0]
      ?.executionBindingId,
    undefined,
  );
  const other = mapSessionSummaryToTaskMeta(
    { ...summary, executionBindingId: "other-binding" },
    { ...scope, workspaceIdentity: "other" },
  );
  assert.equal(
    mergeTaskIndexRowsWithSessions({ taskIndexItems: [stored], sessions: [other] })[0],
    stored,
  );
});

test("member marker survives cold task join, clears with an ordinary summary and stays identity scoped", () => {
  const executionSetMember = { executionSetId: "a".repeat(32), repositoryId: "b".repeat(32) };
  const session = mapSessionSummaryToTaskMeta(
    sessionSummarySchema.parse({ ...summary, executionSetMember }),
    scope,
  );
  const stored = { ...session, executionSetMember: undefined };
  assert.deepEqual(
    mergeTaskIndexRowsWithSessions({ taskIndexItems: [stored], sessions: [session] })[0]
      ?.executionSetMember,
    executionSetMember,
  );
  const ordinary = mapSessionSummaryToTaskMeta(summary, { ...scope, previous: session });
  assert.equal(ordinary.executionSetMember, undefined);
  assert.equal(
    mergeTaskIndexRowsWithSessions({ taskIndexItems: [session], sessions: [ordinary] })[0]
      ?.executionSetMember,
    undefined,
  );
  const foreign = { ...session, workspaceIdentity: "other-host" };
  assert.equal(
    mergeTaskIndexRowsWithSessions({ taskIndexItems: [stored], sessions: [foreign] })[0],
    stored,
  );
});
