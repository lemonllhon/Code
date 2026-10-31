import assert from "node:assert/strict";
import test from "node:test";
import type { ForkCommitBundle, SessionId } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { createSelectionSideConversation } from "./session-fork.js";

test("selection creation commits a snapshot reference without reading or copying parent transcript", async () => {
  let reads = 0;
  let committed: ForkCommitBundle | undefined;
  const runtime = {
    sessionId: "parent",
    config: { mode: "agent" },
    rootTraceContext: { traceId: "fixture" },
    getSessionModelSelection: () => undefined,
    sessionStore: {
      getSession: async () => ({
        id: "parent",
        projectID: "fixture",
        directory: "/fixture",
        title: "Fixture",
        slug: "fixture",
        version: "test",
        time: { created: 1, updated: 1 },
      }),
      messages: async () => {
        reads++;
        return [];
      },
      captureSelectionSideContext: async () => ({
        snapshotId: "immutable-context",
        messageCount: 1500,
        partCount: 6000,
        loadedDataBytes: 0,
        reused: true,
      }),
      commitForkBundle: async (bundle: ForkCommitBundle) => {
        committed = bundle;
        return { ...bundle.child, time: { created: 1, updated: 1 } };
      },
    },
  } as unknown as AgentRuntimeInternal;
  const result = await createSelectionSideConversation.call(runtime, { sourceCommandId: "create" });
  assert.equal(reads, 0);
  assert.equal(result.copiedMessageCount, 1500);
  assert.deepEqual(committed?.inheritedContext, { snapshotId: "immutable-context" });
  assert.equal(committed?.messages.length, 1, "only the child boundary is physically persisted");
  assert.equal(committed?.commandFact.ack.result.type, "createSelectionSideSession");
  assert.equal(committed?.child.parentID, "parent" as SessionId);
});
