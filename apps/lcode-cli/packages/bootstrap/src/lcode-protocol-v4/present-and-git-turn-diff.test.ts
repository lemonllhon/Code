import assert from "node:assert/strict";
import test from "node:test";
import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
  SessionEventType,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type TurnId,
} from "@lcode/contracts";
import { workspaceEventsFromSessionEntries } from "@lcode/core";
import {
  buildColdFileChangeSummariesTailFirst,
} from "./deferred-file-change-summaries.js";
import { readConversationFileChangesFromEvents } from "./cold-file-change-summaries.js";
import { ProductProjection } from "./product-projection.js";
import { toProtocolToolCallDisplay } from "./product-projection-tool-payloads.js";

test("toProtocolToolCallDisplay forwards present_deliverables in live and hydrated v4 projection", () => {
  const display = {
    kind: "present_deliverables" as const,
    files: [
      {
        path: "/repo/docs/report.md",
        sizeBytes: 256,
        title: "设计报告",
      },
    ],
  };

  assert.deepEqual(toProtocolToolCallDisplay(display), display);
});

test("pure git_turn_diff turn projects active fileChanges without exposing canRewindFiles and survives cold hydration", async () => {
  const sessionId = "sess-git-diff" as SessionId;
  const projection = new ProductProjection(sessionId, "observed");
  let seq = 0;
  const emit = (type: SessionEventType, payload: unknown, turnId = "turn-bash") => {
    projection.applyEvent({
      id: `ev-${++seq}` as SessionEvent["id"],
      sessionId,
      turnId: turnId as TurnId,
      traceId: "trace-1" as SessionEvent["traceId"],
      sequenceNumber: seq,
      timestamp: new Date(10_000 + seq * 100),
      type,
      payload,
    });
  };

  emit(SessionEventType.TurnStarted, {
    turnNumber: 1,
    input: "Run codegen",
    messageId: "msg-user-1",
  });
  emit(SessionEventType.ModelComplete, {
    content: "Codegen completed.",
    querySource: "main_turn",
    stopReason: "stop",
    toolCallCount: 0,
    usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    fileChanges: {
      files: 1,
      additions: 12,
      deletions: 0,
      rewindable: false,
      targetMessageId: "msg-user-1",
      items: [
        {
          path: "/repo/src/gen.ts",
          additions: 12,
          deletions: 0,
          writeCount: 1,
          provenance: "git_turn_diff",
          toolNames: ["Bash"],
        },
      ],
    },
  });
  emit(SessionEventType.TurnComplete, {
    result: "Codegen completed.",
    durationMs: 250,
    toolCallCount: 1,
    totalTokens: 120,
  });

  const snapshot = projection.getSnapshot();
  const header = snapshot.rows.window.find((row) => row.kind === "turnHeader");
  assert.equal(header?.kind, "turnHeader");
  assert.deepEqual(header?.fileChanges, {
    files: 1,
    additions: 12,
    deletions: 0,
    state: "active",
  });
  assert.equal(header?.actions?.canRewindFiles, undefined);

  // Simulate cold hydration from SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF
  const entries: SessionEntryInfo[] = [
    {
      id: "workspace-git-turn-diff:turn-bash",
      sessionID: sessionId,
      type: SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
      time: { created: 10_200, updated: 10_200 },
      data: {
        eventId: "ev-2",
        sequenceNumber: 2,
        traceId: "trace-1",
        turnId: "turn-bash",
        payload: {
          targetMessageId: "msg-user-1",
          fileChanges: {
            files: 1,
            additions: 12,
            deletions: 0,
            rewindable: false,
            targetMessageId: "msg-user-1",
            items: [
              {
                path: "/repo/src/gen.ts",
                additions: 12,
                deletions: 0,
                writeCount: 1,
                provenance: "git_turn_diff",
                toolNames: ["Bash"],
              },
            ],
          },
        },
      },
    },
  ];
  const coldEvents = workspaceEventsFromSessionEntries(sessionId, entries, []);
  const coldTail = await buildColdFileChangeSummariesTailFirst({
    events: coldEvents,
    messageIds: ["msg-user-1"],
    readArtifact: async () => {
      throw new Error("no checkpoint artifact expected");
    },
  });
  assert.equal(coldTail.summaries.get("msg-user-1")?.files, 1);
  assert.equal(coldTail.summaries.get("msg-user-1")?.rewindable, false);

  const detail = await readConversationFileChangesFromEvents({
    events: coldEvents,
    messageIds: ["msg-user-1"],
    readArtifact: async () => {
      throw new Error("no checkpoint artifact expected");
    },
    targetTurnId: "turn-bash" as TurnId,
  });
  assert.equal(detail.files, 1);
  assert.deepEqual(detail.items[0]?.toolNames, ["Bash"]);
  assert.equal(detail.items[0]?.path, "/repo/src/gen.ts");
});

test("mixed Edit + Bash turn merges git_turn_diff into fetchFileChanges while keeping Edit checkpoint rewindable", async () => {
  const sessionId = "sess-mixed" as SessionId;
  const events: SessionEvent[] = [
    {
      id: "ev-cp" as SessionEvent["id"],
      sessionId,
      turnId: "turn-mixed" as TurnId,
      traceId: "trace-m" as SessionEvent["traceId"],
      sequenceNumber: 1,
      timestamp: new Date(1_000),
      type: SessionEventType.CheckpointCreated,
      payload: {
        checkpointId: "cp-1",
        messageId: "msg-u2",
        targetMessageId: "msg-u2",
        scope: RewindScope.Workspace,
        snapshotRef: "artifact://cp-1",
      },
    },
    {
      id: "ev-mc" as SessionEvent["id"],
      sessionId,
      turnId: "turn-mixed" as TurnId,
      traceId: "trace-m" as SessionEvent["traceId"],
      sequenceNumber: 2,
      timestamp: new Date(2_000),
      type: SessionEventType.ModelComplete,
      payload: {
        content: "Done",
        stopReason: "stop",
        usage: {},
        fileChanges: {
          files: 2,
          additions: 6,
          deletions: 0,
          rewindable: true,
          targetMessageId: "msg-u2",
          items: [
            {
              path: "/repo/a.ts",
              additions: 1,
              deletions: 0,
              writeCount: 1,
              provenance: "builtin_file_tool",
              toolNames: ["Edit"],
            },
            {
              path: "/repo/b.gen.ts",
              additions: 5,
              deletions: 0,
              writeCount: 1,
              provenance: "git_turn_diff",
              toolNames: ["Bash"],
            },
          ],
        },
      },
    },
  ];

  const readArtifact = async () =>
    JSON.stringify({
      version: 1,
      kind: "workspace_file_before_change",
      provenance: "builtin_file_tool",
      createdAt: "2026-12-13T00:00:00Z",
      toolCallId: "tc-edit",
      toolName: "Edit",
      files: [
        {
          path: "/repo/a.ts",
          existedBefore: true,
          beforeContent: "const x = 1;\n",
          afterContent: "const x = 1;\nconst y = 2;\n",
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 2,
              lines: [" const x = 1;", "+const y = 2;"],
            },
          ],
        },
      ],
    });

  const detail = await readConversationFileChangesFromEvents({
    events,
    messageIds: ["msg-u2"],
    readArtifact,
    targetTurnId: "turn-mixed" as TurnId,
  });
  assert.equal(detail.files, 2);
  assert.deepEqual(
    detail.items.map((item) => ({ path: item.path, toolNames: item.toolNames })),
    [
      { path: "/repo/a.ts", toolNames: ["Edit"] },
      { path: "/repo/b.gen.ts", toolNames: ["Bash"] },
    ],
  );

  const coldTail = await buildColdFileChangeSummariesTailFirst({
    events,
    messageIds: ["msg-u2"],
    readArtifact,
  });
  const summary = coldTail.summaries.get("msg-u2");
  assert.equal(summary?.files, 2);
  assert.equal(summary?.rewindable, true);
});
