import assert from "node:assert/strict";
import test from "node:test";
import type { SessionInfo } from "@lcode/contracts";
import { collectSessionFileScope } from "./session-file-scope.js";
import { listSessionSubagents } from "./server-operations.js";
import {
  lcodeSessionSubagentsParamsSchema,
  lcodeSessionSubagentsResultSchema,
} from "@lcode/shared";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";

test("Host file scope follows real persisted descendants without consulting stale actor IDs", async () => {
  const root = { id: "root", workspaceID: "one", taskType: "interactive" } as SessionInfo;
  const rows = [
    root,
    { id: "actor", parentID: "root", workspaceID: "one", taskType: "workflow_child" },
    { id: "nested", parentID: "actor", workspaceID: "one", taskType: "nested_workflow_child" },
    { id: "agent", parentID: "nested", workspaceID: "one", taskType: "subagent_child" },
    { id: "legacy", parentID: "agent", taskType: "subagent_child" },
    { id: "side", parentID: "root", workspaceID: "one", taskType: "selection_side_chat" },
    { id: "other", parentID: "root", workspaceID: "two", taskType: "workflow_child" },
    { id: "unrelated", parentID: "elsewhere", workspaceID: "one", taskType: "workflow_child" },
  ] as SessionInfo[];
  const calls: string[] = [];
  const scope = await collectSessionFileScope(
    {
      listSessions: async (input) => {
        assert.equal(input?.includeArchived, true);
        calls.push(input!.parentID!);
        return rows; // deliberately broad adapter: owner still validates every row
      },
    },
    root,
    async (session) => session.workspaceID ?? "one",
  );
  assert.deepEqual(scope, ["root", "actor", "nested", "agent", "legacy"]);
  assert.deepEqual(calls, scope);
});

test("directory I/O failures never become a successful partial scope", async () => {
  const cause = new Error("fixture storage failure");
  await assert.rejects(
    collectSessionFileScope(
      {
        listSessions: async () => {
          throw cause;
        },
      },
      { id: "root" } as SessionInfo,
      async () => "one",
    ),
    (error) => error === cause,
  );
});

test("authoritative file scope is opt-in on the existing strict Host query without activating a runtime", async () => {
  const f = childHistoryFixture();
  let queries = 0;
  f.store.listSessions = async () => {
    queries++;
    return [];
  };
  const ordinary = await listSessionSubagents(f.context, { sessionId: f.sessionId });
  assert.equal(ordinary.fileScopeSessionIds, undefined);
  assert.equal(queries, 0);
  const result = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, { sessionId: f.sessionId, includeFileScope: true }),
  );
  assert.deepEqual(result.fileScopeSessionIds, [f.sessionId]);
  assert.equal(queries, 1);
  assert.equal(f.appCreations(), 0);
  assert.equal(
    lcodeSessionSubagentsParamsSchema.safeParse({
      sessionId: f.sessionId,
      includeFileScope: "true",
    }).success,
    false,
  );
});

test("fileScopeOnly skips loading parent and child messages while preserving authoritative fileScopeSessionIds", async () => {
  const f = childHistoryFixture();
  let messageReads = 0;
  f.store.messages = async () => {
    messageReads++;
    return [];
  };
  f.store.listSessions = async (input) =>
    input?.parentID === f.sessionId
      ? [
          {
            id: "child-1",
            parentID: f.sessionId,
            taskType: "subagent_child",
            workspaceID: f.stored.workspaceID,
          } as SessionInfo,
        ]
      : [];
  const result = lcodeSessionSubagentsResultSchema.parse(
    await listSessionSubagents(f.context, {
      sessionId: f.sessionId,
      includeFileScope: true,
      fileScopeOnly: true,
    }),
  );
  assert.deepEqual(result.fileScopeSessionIds, [f.sessionId, "child-1"]);
  assert.deepEqual(result.childSessionIds, ["child-1"]);
  assert.equal(messageReads, 0, "fileScopeOnly must not deserialize session messages/parts");
  assert.equal(f.appCreations(), 0);
});
