import assert from "node:assert/strict";
import test from "node:test";
import type { MessageId, PartId, ProjectId, SessionId } from "@lcode/contracts";
import { createSqliteSessionStore } from "../session-store.js";

test("taskCleanup physically deletes root task, internal subagents and dwf actors while preserving forked independent tasks and siblings", async (t) => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  t.after(() => store.close());
  const workspacePath = "/fixture/app";

  for (const item of [
    { id: "root", taskType: "interactive" as const, workspaceID: workspacePath },
    {
      id: "subagent-1",
      taskType: "subagent_child" as const,
      parentID: "root" as SessionId,
      workspaceID: workspacePath,
    },
    {
      id: "nested-wf-child",
      taskType: "nested_workflow_child" as const,
      parentID: "subagent-1" as SessionId,
      workspaceID: workspacePath,
    },
    {
      id: "forked-independent",
      taskType: "fork" as const,
      parentID: "root" as SessionId,
      workspaceID: workspacePath,
    },
    {
      id: "forked-subagent",
      taskType: "subagent_child" as const,
      parentID: "forked-independent" as SessionId,
      workspaceID: workspacePath,
    },
    { id: "sibling", taskType: "interactive" as const, workspaceID: workspacePath },
    { id: "remote-other", taskType: "interactive" as const, workspaceID: "remote:ssh:other:/fixture/app" },
  ]) {
    await store.createSession({
      id: item.id as SessionId,
      projectID: "app" as ProjectId,
      slug: item.id,
      title: item.id,
      directory: workspacePath,
      path: workspacePath,
      workspaceID: item.workspaceID as never,
      taskType: item.taskType,
      ...(item.parentID ? { parentID: item.parentID } : {}),
      version: "test",
    });
    await store.saveMessage({
      id: `msg-${item.id}` as MessageId,
      sessionID: item.id as SessionId,
      role: "user",
      time: { created: 1 },
      agent: "agent",
    });
    await store.savePart({
      id: `part-${item.id}` as PartId,
      messageID: `msg-${item.id}` as MessageId,
      sessionID: item.id as SessionId,
      type: "text",
      text: `content-${item.id}`,
    });
  }

  const dwf = store.workflowJournalStore();
  dwf.createRun({
    runId: "dwf-1",
    parentSessionId: "root",
    cwd: workspacePath,
    scriptHash: "hash",
    scriptText: "return 1;",
    args: {},
    caps: { maxConcurrency: 1 },
    spentTokens: 0,
    status: "completed",
  });
  dwf.putActor({
    runId: "dwf-1",
    siteId: "site-1",
    ordinal: 0,
    persona: {},
    sessionId: "dwf-actor-sess-1",
  });

  await assert.rejects(
    store.taskCleanup({
      workspacePath,
      workspaceIdentity: "remote:ssh:other:/fixture/app",
      rootSessionId: "root",
    }),
    /outside/,
  );
  await assert.rejects(
    store.taskCleanup({ workspacePath, rootSessionId: "subagent-1" }),
    /top-level task/,
  );

  const matching = await store.taskCleanup({ workspacePath, rootSessionId: "root" });
  const query = { workspacePath, rootSessionId: "root", includeMessageCount: true } as const;
  const preview = await store.taskCleanup(query);
  assert.deepEqual(preview, { ...matching, messageCount: 1 });
  assert.equal(store.debugCounts("root" as SessionId).messages, 1);
  await assert.rejects(
    store.taskCleanup({ ...query, sessionIds: matching.sessionIds }),
    /query-only/,
  );
  await assert.rejects(store.taskCleanup({ ...query, workspacePath: "/other" }), /outside/);
  assert.deepEqual(matching.sessionIds, [
    "dwf-actor-sess-1",
    "nested-wf-child",
    "root",
    "subagent-1",
  ]);

  const deleted = await store.taskCleanup({
    workspacePath,
    rootSessionId: "root",
    sessionIds: matching.sessionIds,
  });
  assert.deepEqual(deleted, matching);

  for (const removed of ["root", "subagent-1", "nested-wf-child"] as const) {
    assert.equal(await store.getSession(removed as SessionId), null);
    assert.equal(store.debugCounts(removed as SessionId).messages, 0);
    assert.equal(store.debugCounts(removed as SessionId).parts, 0);
  }
  for (const kept of ["forked-independent", "forked-subagent", "sibling", "remote-other"] as const) {
    assert.ok(await store.getSession(kept as SessionId), `${kept} must remain untouched`);
    assert.equal(store.debugCounts(kept as SessionId).messages, 1);
  }

  // Retry after SQLite delete returns persisted journal IDs for idempotent diagnostics cleanup.
  assert.deepEqual(await store.taskCleanup({ workspacePath, rootSessionId: "root" }), matching);
  assert.deepEqual(await store.taskCleanup(query), { ...matching, messageCount: 0 });
});

test("taskCleanup matches worktree-bound tasks by their origin project workspace scope", async (t) => {
  const store = createSqliteSessionStore({ dbPath: ":memory:" });
  t.after(() => store.close());

  const originPath = "/fixture/origin-repo";
  const checkoutPath = "/fixture/worktrees/tree-1";
  await store.createSession({
    id: "wt-task" as SessionId,
    projectID: "app" as ProjectId,
    slug: "wt-task",
    title: "wt-task",
    directory: checkoutPath,
    path: checkoutPath,
    workspaceID: checkoutPath as never,
    version: "test",
  });
  await store.saveSessionEntry({
    id: "entry-wt",
    sessionID: "wt-task" as SessionId,
    type: "runtime/worktree_binding",
    time: { created: 1, updated: 1 },
    data: {
      executionBindingId: "binding-1",
      originWorkspacePath: originPath,
      workspacePath: checkoutPath,
    },
  });

  await assert.rejects(
    store.taskCleanup({ workspacePath: "/fixture/unrelated", rootSessionId: "wt-task" }),
    /outside/,
  );
  const matching = await store.taskCleanup({ workspacePath: originPath, rootSessionId: "wt-task" });
  assert.deepEqual(matching.sessionIds, ["wt-task"]);
  await store.taskCleanup({
    workspacePath: originPath,
    rootSessionId: "wt-task",
    sessionIds: matching.sessionIds,
  });
  assert.equal(await store.getSession("wt-task" as SessionId), null);
});
