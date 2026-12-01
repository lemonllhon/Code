import assert from "node:assert/strict";
import test from "node:test";
import {
  RewindScope,
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  createRootTraceContext,
  createToolArtifactUri,
  createInMemorySessionEventStore,
  type MessageId,
  type MessageWithParts,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type ToolArtifactStorePort,
} from "@lcode/contracts";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { MessageHistoryImpl } from "../../agent/message-history.js";
import {
  restoreWorkspaceCheckpointEntries,
  workspaceEventsFromSessionEntries,
} from "./workspace-checkpoint-persistence.js";
import type { AgentRuntimeInternal } from "../internal.js";

function makeCheckpointEntry(
  id: string,
  sequenceNumber: number,
  created: number,
): SessionEntryInfo {
  return {
    id: `workspace-checkpoint:${id}`,
    sessionID: "sess-1" as SessionId,
    type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
    time: { created, updated: created },
    data: {
      eventId: id,
      sequenceNumber,
      traceId: "trace-1",
      payload: {
        checkpointId: id,
        scope: RewindScope.Workspace,
        messageId: "msg-1",
        targetMessageId: "msg-1",
        snapshotRef: `artifact://${id}`,
      },
    },
  };
}

test("restoreWorkspaceCheckpointEntries sorts pre-parsed entries and restores via appendBatch", async () => {
  const baseStore = createInMemorySessionEventStore();
  let appendBatchCalls = 0;
  let appendCalls = 0;
  const eventStore = {
    ...baseStore,
    getEvents: (sid: SessionId) => baseStore.getEvents(sid),
    append: async (event: SessionEvent) => {
      appendCalls += 1;
      return baseStore.append(event);
    },
    appendBatch: async (events: readonly SessionEvent[]) => {
      appendBatchCalls += 1;
      return baseStore.appendBatch(events);
    },
  };
  const entries = [
    makeCheckpointEntry("cp-3", 30, 300),
    makeCheckpointEntry("cp-1", 10, 100),
    makeCheckpointEntry("cp-2", 20, 200),
    makeCheckpointEntry("cp-2", 25, 250), // duplicate checkpointId
  ];
  const runtime = {
    sessionId: "sess-1" as SessionId,
    eventStore,
    sessionStore: {
      sessionEntries: async () => entries,
    },
  } as unknown as AgentRuntimeInternal;

  await restoreWorkspaceCheckpointEntries(
    runtime,
    createRootTraceContext({ sessionId: "sess-1" as SessionId }),
  );
  assert.equal(appendBatchCalls, 1);
  assert.equal(appendCalls, 0);
  const restored = await baseStore.getEvents("sess-1" as SessionId);
  assert.deepEqual(
    restored.map((event) => (event.payload as { checkpointId: string }).checkpointId),
    ["cp-1", "cp-2", "cp-3"],
  );
  assert.deepEqual(
    restored.map((event) => event.sequenceNumber),
    [10, 20, 30],
  );
});

test("workspaceEventsFromSessionEntries filters unrelated entry types before sorting and deduplicates", () => {
  const entries: SessionEntryInfo[] = [
    {
      id: "other-1",
      sessionID: "sess-1" as SessionId,
      type: "runtime/other",
      time: { created: 10, updated: 10 },
      data: { unrelated: true },
    },
    makeCheckpointEntry("cp-b", 2, 200),
    makeCheckpointEntry("cp-a", 1, 100),
  ];
  const events = workspaceEventsFromSessionEntries("sess-1" as SessionId, entries, []);
  assert.deepEqual(
    events.map((event) => (event.payload as { checkpointId: string }).checkpointId),
    ["cp-a", "cp-b"],
  );
});

test("hydrateMessageHistoryFromSession skips tool attachment artifact reads without valid modelContentLayout", async () => {
  const readUris: string[] = [];
  const artifactStore = {
    readToolResultArtifact: async ({ uri }: { uri: string }) => {
      readUris.push(uri);
      return { content: "data:image/png;base64,AAAA" };
    },
  } as unknown as ToolArtifactStorePort;

  const skippedUri = createToolArtifactUri("skipped-no-layout");
  const readUri = createToolArtifactUri("read-with-layout");
  const messages: MessageWithParts[] = [
    {
      info: {
        id: "msg-u1" as MessageId,
        sessionID: "sess-1" as SessionId,
        role: "user",
        time: { created: 1 },
      },
      parts: [
        {
          id: "part-u1",
          sessionID: "sess-1" as SessionId,
          messageID: "msg-u1" as MessageId,
          type: "text",
          text: "check files",
        },
      ],
    },
    {
      info: {
        id: "msg-a1" as MessageId,
        sessionID: "sess-1" as SessionId,
        role: "assistant",
        parentID: "msg-u1" as MessageId,
        time: { created: 2, completed: 3 },
      },
      parts: [
        {
          id: "part-t1",
          sessionID: "sess-1" as SessionId,
          messageID: "msg-a1" as MessageId,
          type: "tool",
          callID: "call-1",
          tool: "Read",
          state: {
            status: "completed",
            input: { file_path: "a.png" },
            output: "legacy output",
            attachments: [
              {
                id: "att-1",
                sessionID: "sess-1" as SessionId,
                messageID: "msg-a1" as MessageId,
                type: "file",
                mime: "image/png",
                url: skippedUri,
              },
            ],
            time: { start: 2, end: 3 },
          },
        },
        {
          id: "part-t2",
          sessionID: "sess-1" as SessionId,
          messageID: "msg-a1" as MessageId,
          type: "tool",
          callID: "call-2",
          tool: "Read",
          state: {
            status: "completed",
            input: { file_path: "b.png" },
            output: "fallback",
            metadata: {
              modelContentLayout: [{ type: "attachment", attachmentIndex: 0 }],
            },
            attachments: [
              {
                id: "att-2",
                sessionID: "sess-1" as SessionId,
                messageID: "msg-a1" as MessageId,
                type: "file",
                mime: "image/png",
                url: readUri,
              },
            ],
            time: { start: 2, end: 3 },
          },
        },
      ],
    },
  ];

  const history = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({
    artifactStore,
    history,
    messages,
  });
  assert.deepEqual(readUris, [readUri]);
});
