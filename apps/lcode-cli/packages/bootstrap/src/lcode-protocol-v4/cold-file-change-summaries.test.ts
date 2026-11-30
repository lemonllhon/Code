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

test("single-write edit checkpoint reuses structuredPatch without re-diffing full content", async () => {
  const events = [checkpointEvent(0, "single-edit")];
  const summaries = await buildColdFileChangeSummaries({
    events,
    messageIds: ["single-edit"],
    readArtifact: async () =>
      JSON.stringify({
        version: 1,
        kind: "workspace_file_before_change",
        createdAt: "fixture",
        toolCallId: "0",
        toolName: "Edit",
        files: [
          {
            path: "src/app.ts",
            existedBefore: true,
            beforeContent: "const x = 1;\nconst y = 2;\n",
            structuredPatch: [
              {
                oldStart: 1,
                oldLines: 2,
                newStart: 1,
                newLines: 3,
                lines: [" const x = 1;", "-const y = 2;", "+const y = 3;", "+const z = 4;"],
              },
            ],
          },
        ],
      }),
  });
  const summary = summaries.get("single-edit");
  assert.equal(summary?.files, 1);
  assert.equal(summary?.additions, 2);
  assert.equal(summary?.deletions, 1);
  assert.equal(summary?.items[0]?.writeCount, 1);
});

test("multi-write turn computes net diff from first beforeContent to latest resolvable afterContent", async () => {
  const events = [checkpointEvent(0, "multi"), checkpointEvent(1, "multi")];
  const summaries = await buildColdFileChangeSummaries({
    events,
    messageIds: ["multi"],
    readArtifact: async (uri) =>
      JSON.stringify({
        version: 1,
        kind: "workspace_file_before_change",
        createdAt: "fixture",
        toolCallId: uri,
        toolName: "Edit",
        files: [
          uri === "0"
            ? {
                path: "src/net.ts",
                existedBefore: true,
                beforeContent: "line1\nline2\n",
                structuredPatch: [
                  {
                    oldStart: 1,
                    oldLines: 2,
                    newStart: 1,
                    newLines: 2,
                    lines: [" line1", "-line2", "+line2-temp"],
                  },
                ],
              }
            : {
                path: "src/net.ts",
                existedBefore: true,
                beforeContent: "line1\nline2-temp\n",
                structuredPatch: [
                  {
                    oldStart: 1,
                    oldLines: 2,
                    newStart: 1,
                    newLines: 2,
                    lines: [" line1", "-line2-temp", "+line2"],
                  },
                ],
              },
        ],
      }),
  });
  const summary = summaries.get("multi");
  assert.equal(summary?.files, 1);
  // 两次编辑互相抵消，净变更必须为 +0 / -0（而不是累加两次 patch 的 +2 / -2）。
  assert.equal(summary?.additions, 0);
  assert.equal(summary?.deletions, 0);
  assert.equal(summary?.items[0]?.writeCount, 2);
});
