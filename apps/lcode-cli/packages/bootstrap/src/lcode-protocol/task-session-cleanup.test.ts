import assert from "node:assert/strict";
import test from "node:test";
import { cleanupTaskSessions } from "./task-session-cleanup.js";
import { toProtocolError, type LCodeProtocolAgentServerContext } from "./server-types.js";

test("cleanupTaskSessions rejects running tasks, cleans resident & cold sessions, and flushes V4 index removal", async () => {
  const calls: string[] = [];
  const disposedV4: string[] = [];
  let busy = true;

  const context = {
    sessions: new Map([
      [
        "task-hot",
        {
          app: {
            runtime: { hasResidencyBlockingWork: () => busy },
            close: async () => {
              calls.push("close:task-hot");
            },
          },
          eventStore: {
            deleteSession: async () => {
              calls.push("events:task-hot");
            },
          },
        },
      ],
    ]),
    deps: {
      sessionStore: {
        taskCleanup: async (params: { sessionIds?: string[] }) => {
          calls.push(params.sessionIds ? "purge" : "query");
          return { sessionIds: ["task-hot", "child-cold"] };
        },
      },
      deleteSessionDiagnostics: async (ids: string[]) => {
        calls.push(`diagnostics:${ids.join(",")}`);
      },
    },
    v4Interactions: { hasPendingForSession: () => false },
    v4Gateway: {
      hasResidencyBlockingCommands: () => false,
      disposeSession: (id: string) => {
        disposedV4.push(id);
      },
    },
    sessionResidentPool: {
      withMaintenance: async (ids: string[], run: () => Promise<unknown>) => {
        calls.push(`maintenance:${ids.sort().join(",")}`);
        return run();
      },
    },
  } as unknown as LCodeProtocolAgentServerContext;

  const queryParams = { workspacePath: "/fixture/app", rootSessionId: "task-hot" };
  assert.deepEqual(await cleanupTaskSessions(context, queryParams), {
    sessionIds: ["task-hot", "child-cold"],
  });

  const commitParams = {
    ...queryParams,
    sessionIds: ["task-hot", "child-cold"],
  };
  for (const [sessionIds, code] of [
    [["task-hot", "child-cold"], "TASK_CLEANUP_BUSY"],
    [["task-hot"], "TASK_CLEANUP_SCOPE_CHANGED"],
    [["task-hot", "unrelated"], "TASK_CLEANUP_SCOPE_CHANGED"],
  ] as const) {
    await assert.rejects(cleanupTaskSessions(context, { ...commitParams, sessionIds }), (err) => {
      assert.partialDeepStrictEqual(toProtocolError(err), { code: -32603, data: { code } });
      return true;
    });
    assert.equal(context.sessions.has("task-hot"), true);
    assert.deepEqual(disposedV4, []);
    assert.deepEqual(
      calls.splice(0).filter((call) => call !== "query" && !call.startsWith("maintenance:")),
      [],
    );
  }

  busy = false;
  const result = await cleanupTaskSessions(context, commitParams);
  assert.deepEqual(result, { sessionIds: ["task-hot", "child-cold"] });
  assert.equal(context.sessions.has("task-hot"), false);
  assert.deepEqual(disposedV4.sort(), ["child-cold", "task-hot"]);
  assert.equal(calls.at(-1), "diagnostics:task-hot,child-cold");
});
