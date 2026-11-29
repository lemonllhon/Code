import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { RewindScope, SessionEventType, type SessionEvent } from "@lcode/contracts";
import { buildColdFileChangeSummaries } from "./cold-file-change-summaries.js";

function checkpointEvent(index: number, messageId: string): SessionEvent {
  return {
    id: `event-${index}` as SessionEvent["id"],
    sessionId: "session" as SessionEvent["sessionId"],
    traceId: "trace" as SessionEvent["traceId"],
    timestamp: new Date(index),
    sequenceNumber: index + 1,
    type: SessionEventType.CheckpointCreated,
    payload: {
      checkpointId: String(index),
      messageId,
      scope: RewindScope.Workspace,
      snapshotRef: String(index),
    },
  };
}

test("one long turn reads at most eight checkpoints concurrently and folds them in write order", async () => {
  const events = Array.from({ length: 19 }, (_, index) => checkpointEvent(index, "user"));
  const first = Promise.withResolvers<void>();
  let active = 0;
  let peak = 0;
  const pending = buildColdFileChangeSummaries({
    events,
    messageIds: ["user"],
    readArtifact: async (uri) => {
      active++;
      peak = Math.max(peak, active);
      if (uri === "0") await first.promise;
      else await setImmediate();
      active--;
      const index = Number(uri);
      return JSON.stringify({
        version: 1,
        kind: "workspace_file_before_change",
        createdAt: "fixture",
        toolCallId: uri,
        toolName: "Edit",
        files: [
          {
            path: "file",
            existedBefore: true,
            beforeContent: "a\n".repeat(index),
            afterContent: "a\n".repeat(index + 1),
            structuredPatch: [],
          },
        ],
      });
    },
  });
  await setImmediate();
  first.resolve();
  const summaries = await pending;
  assert.equal(peak, 8);
  assert.equal(summaries.get("user")?.additions, 19);
  assert.equal(summaries.get("user")?.deletions, 0);
});

test("missing checkpoints omit only their message summary", async (t) => {
  const events = [checkpointEvent(0, "damaged"), checkpointEvent(1, "other")];
  const onArtifactError = t.mock.fn();
  const summaries = await buildColdFileChangeSummaries({
    events,
    messageIds: ["damaged", "other"],
    onArtifactError,
    readArtifact: async (uri) => {
      if (uri === "0") throw new Error("missing checkpoint");
      return JSON.stringify({
        version: 1,
        kind: "workspace_file_before_change",
        createdAt: "fixture",
        toolCallId: uri,
        toolName: "Edit",
        files: [
          {
            path: "file",
            existedBefore: false,
            beforeContent: null,
            afterContent: "created\n",
            structuredPatch: [],
          },
        ],
      });
    },
  });
  assert.equal(summaries.has("damaged"), false);
  assert.equal(summaries.get("other")?.additions, 1);
  assert.deepEqual(
    onArtifactError.mock.calls.map((call) => call.arguments[0]),
    ["damaged"],
  );
});
