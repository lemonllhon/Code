import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createV4HydrationHost } from "./v4-bridge-hydration.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import { childHistoryFixture } from "./child-history-readonly.fixture.js";
import { createV4ReadHost } from "./v4-bridge-read-host.js";
import { browserFixture } from "./browser-control-broker.fixture.js";
import {
  createInMemorySessionEventStore,
  RewindScope,
  type FileSystemPort,
  type SessionEntryInfo,
  type SessionEvent,
  type SessionId,
  type ToolArtifactStorePort,
} from "@lcode/contracts";
import type { LCodeProtocolSessionRecord } from "./server-types.js";
import { resolveConversationReader } from "./conversation-reader.js";

test("history reader exports one raw prefix while the runtime advances", async (t) => {
  const f = childHistoryFixture();
  const eventStore = createInMemorySessionEventStore();
  const fact: Omit<SessionEvent, "id"> = {
    sessionId: f.sessionId as SessionId,
    sequenceNumber: 0,
    type: "session_title_updated",
    traceId: "trace" as SessionEvent["traceId"],
    timestamp: new Date(0),
    payload: { title: "fixture" },
  };
  const first = await eventStore.append({ ...fact, id: "first" as SessionEvent["id"] });
  const read = eventStore.getEvents.bind(eventStore);
  t.mock.method(eventStore, "getEvents", async (id: SessionId) => {
    const captured = read(id);
    await eventStore.append({ ...fact, id: "later" as SessionEvent["id"] });
    return captured;
  });
  f.context.sessions.set("parent", {
    workspace: { workspacePath: "fixture", workspaceKey: "fixture" },
    eventStore,
    app: {},
  } as unknown as LCodeProtocolSessionRecord);
  const loaded = await resolveConversationReader(f.context, f.sessionId);
  assert.equal(loaded.sourceEventSeq, first.sequenceNumber);
  assert.deepEqual(
    loaded.memoryEvents.map((event) => event.id),
    [first.id],
  );
  assert.equal(await eventStore.getLatestSequenceNumber(f.sessionId as SessionId), 2);
});

test("parent-inactive child hydration reads the durable transcript without an executable record", async () => {
  const f = childHistoryFixture();
  const loaded = await createV4HydrationHost(f.context, undefined).loadPersistedEvents!(
    f.sessionId,
  );
  assert.ok(
    loaded.events.some((event) => JSON.stringify(event.payload).includes("saved child reply")),
  );
  assert.equal(f.context.sessions.size, 0);
  assert.equal(f.appCreations(), 0);
});

test("cold history overlaps immutable artifact reads with configuration and reuses metadata", async (t) => {
  const f = childHistoryFixture();
  const getSession = t.mock.method(f.store, "getSession");
  f.store.sessionEntries = async ({ type }) =>
    type
      ? []
      : [
          {
            id: "fixture-entry",
            type: "runtime/workspace_checkpoint",
            time: { created: 2 },
            data: {
              eventId: "fixture-event",
              sequenceNumber: 1,
              traceId: "fixture-trace",
              payload: {
                checkpointId: "fixture-checkpoint",
                messageId: "user",
                scope: RewindScope.Workspace,
                snapshotRef: "lcode-artifact://fixture/checkpoint",
              },
            },
          } as unknown as SessionEntryInfo,
        ];
  const artifactStarted = Promise.withResolvers<void>();
  const releaseArtifact = Promise.withResolvers<void>();
  const modelContextWindow = t.mock.fn(() => 512);
  f.context.deps.conversationReadPorts = {
    artifactStore: {
      async readToolResultArtifact() {
        artifactStarted.resolve();
        await releaseArtifact.promise;
        return {
          content: JSON.stringify({
            version: 1,
            kind: "workspace_file_before_change",
            createdAt: "2026-01-01T00:00:00Z",
            toolCallId: "fixture-tool",
            toolName: "Edit",
            files: [
              {
                path: "sample.ts",
                existedBefore: true,
                beforeContent: "old",
                afterContent: "new",
                structuredPatch: [],
              },
            ],
          }),
        };
      },
    } as unknown as ToolArtifactStorePort,
    fileSystemPort: {} as FileSystemPort,
    modelContextWindow,
  };
  const loading = createV4HydrationHost(f.context, undefined).loadPersistedEvents!(f.sessionId);
  await Promise.race([artifactStarted.promise, loading]);
  await setImmediate();
  const configurationReadsWhileArtifactPending = modelContextWindow.mock.callCount();
  releaseArtifact.resolve();
  const result = await loading;
  assert.equal(configurationReadsWhileArtifactPending, 1);
  assert.equal(
    getSession.mock.calls.filter((call) => call.arguments[0] === f.sessionId).length,
    2,
    "one read for the reader and one independent subagent validation",
  );
  assert.equal(result.usageSeed?.contextWindow.maxTokens, 512);
  assert.ok(result.events.some((event) => JSON.stringify(event.payload).includes("sample.ts")));
  assert.equal(f.appCreations(), 0);
});

for (const clientMode of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`cold child rows query through ${clientMode} reads each transcript once without activating a runtime`, async (t) => {
    const f = childHistoryFixture();
    const messageReads = t.mock.method(f.store, "messages");
    const gateway = createConversationV4Gateway(f.context);
    try {
      const result = await gateway.rowsRange({ sessionId: f.sessionId, limit: 20, clientMode });
      assert.ok(JSON.stringify(result).includes("saved child reply"));
      assert.deepEqual(
        messageReads.mock.calls.map((call) => call.arguments[0].sessionID),
        [f.sessionId],
      );
      assert.equal(f.context.sessions.size, 0);
      assert.equal(f.appCreations(), 0);
    } finally {
      gateway.dispose();
    }
  });
}

test("child capacity comes from its own physical model, never from the active parent model", async () => {
  const f = childHistoryFixture();
  f.context.sessions.set("parent", {
    workspace: { workspacePath: "fixture", workspaceKey: "fixture" },
    eventStore: createInMemorySessionEventStore(),
    app: {
      getModelOption: () => {
        assert.fail("parent capacity must not be read");
      },
    },
  } as unknown as LCodeProtocolSessionRecord);
  f.context.deps.conversationReadPorts = {
    artifactStore: {} as ToolArtifactStorePort,
    fileSystemPort: {} as FileSystemPort,
    modelContextWindow: (selection) => {
      assert.equal(selection.modelId, "child-B");
      return 512;
    },
  };
  const loaded = await createV4HydrationHost(f.context, undefined).loadPersistedEvents!(
    f.sessionId,
  );
  assert.equal(loaded.configSeed?.modelSelection?.modelId, "child-B");
  assert.equal(loaded.usageSeed?.contextWindow.maxTokens, 512);
});

test("parent-inactive attachments validate the child message and prefer the immutable artifact", async () => {
  const f = childHistoryFixture();
  const seen: string[] = [];
  f.messages[0].parts.push({
    type: "file",
    id: "image",
    mime: "image/png",
    url: "changed-image.png",
    metadata: { artifactUri: "lcode-artifact://fixture/image" },
  } as never);
  f.store.messageWithParts = async (input) => {
    assert.equal(input.sessionID, f.sessionId);
    return f.messages[0];
  };
  f.context.deps.conversationReadPorts = {
    artifactStore: {
      readToolResultArtifact: async ({ uri }: { uri: string }) => {
        seen.push(uri);
        return { content: "data:image/png;base64,YWJj" };
      },
    } as unknown as ToolArtifactStorePort,
    fileSystemPort: {
      readBinaryFile: () => {
        assert.fail("changed source path must not be read");
      },
    } as unknown as FileSystemPort,
  };
  const result = await createV4ReadHost(f.context).readSessionAttachment!(f.sessionId, {
    ref: "changed-image.png",
    mime: "image/png",
    maxBytes: 10,
    messageId: "user",
    attachmentIndex: 0,
  });
  assert.equal(Buffer.from(result.bytes).toString(), "abc");
  assert.deepEqual(seen, ["lcode-artifact://fixture/image"]);
  assert.equal(f.appCreations(), 0);
});

test("cold child history cannot revive a retired Browser turn or occupy an actor execution identity", async () => {
  const f = childHistoryFixture();
  const browser = browserFixture();
  f.stored.parentID = "root";
  f.stored.workspaceID = "C:/workspace";
  f.stored.path = "C:/workspace";
  f.stored.directory = "C:/workspace";
  f.context.sessions = browser.sessions;
  browser.sessions.get("root")!.eventStore = createInMemorySessionEventStore();
  const old = browser.port.createChildScope!({ parentSessionId: "root", sessionId: f.sessionId });
  await old.turnEnded!({ sessionId: f.sessionId, turnId: "old" });
  await old.closeSession!({ sessionId: f.sessionId });
  const gateway = createConversationV4Gateway(f.context);
  try {
    await gateway.rowsRange({
      sessionId: f.sessionId,
      limit: 20,
      clientMode: "desktop-continuous",
    });
    assert.equal(f.context.sessions.has(f.sessionId), false);
    const resumed = browser.port.createChildScope!({
      parentSessionId: "root",
      sessionId: f.sessionId,
    });
    await assert.rejects(
      browser.port.list({ sessionId: f.sessionId, turnId: "old" }),
      (error: unknown) => (error as { reason: string }).reason === "turn_inactive",
    );
    await resumed.list({ sessionId: f.sessionId, turnId: "new" });
    await resumed.closeSession!({ sessionId: f.sessionId });
  } finally {
    gateway.dispose();
  }
});

test("persisted history read failures remain explicit instead of producing an empty snapshot", async () => {
  const f = childHistoryFixture();
  f.store.messages = async () => {
    throw new Error("fixture history read failed");
  };
  const gateway = createConversationV4Gateway(f.context);
  try {
    await assert.rejects(
      gateway.rowsRange({ sessionId: f.sessionId, limit: 20, clientMode: "desktop-continuous" }),
      /fixture history read failed/,
    );
  } finally {
    gateway.dispose();
  }
});
