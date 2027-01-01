import assert from "node:assert/strict";
import test from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SessionEventType,
  type FileSystemPort,
  type MessageId,
  type ModelInputMessage,
  type PartId,
  type SessionId,
  type SessionInfo,
  type SessionStorePort,
} from "@lcode/contracts";
import { READ_CONTEXT_REVIEW_CHARACTERS } from "../../context/read-budget.js";
import {
  createRuntimeAssistantEntry,
  createRuntimeUserEntry,
  systemReminderAttachmentEntry,
} from "../../agent/message-history.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";
import { withTurnRecallOverlaysDetached } from "./turn-loop-state.js";
import {
  captureLiveTurnOverlays,
  clearLiveTurnOverlays,
  hydrateTurnRequestStateWithLiveOverlays,
} from "./turn-live-overlay-cache.js";

function stripCacheControl(messages: readonly ModelInputMessage[]): ModelInputMessage[] {
  return messages.map((message) => {
    const { cacheControl: _cacheControl, ...rest } = message;
    return rest;
  });
}

function createMemoryFs(
  readFile: (path: string) => Promise<string>,
  onMemoryRead: () => void,
): FileSystemPort {
  return {
    async listDirectory(request: { path: string }) {
      if (request.path === "/memory") {
        return {
          durationMs: 0,
          entries: [{ kind: "file" as const, name: "prefs.md", path: "/memory/prefs.md" }],
          numEntries: 1,
          path: request.path,
        };
      }
      return { durationMs: 0, entries: [], numEntries: 0, path: request.path };
    },
    async stat(request: { path: string }) {
      return { kind: "file" as const, mtimeMs: 1, path: request.path, sizeBytes: 128 };
    },
    async readTextFile(request: { path: string }) {
      if (request.path === "/memory/prefs.md") onMemoryRead();
      const content = await readFile(request.path);
      return {
        bytesRead: content.length,
        content,
        encoding: "utf8" as const,
        path: request.path,
        revision: { id: "rev-1", sizeBytes: content.length },
        sizeBytes: content.length,
        truncated: false,
      };
    },
    async readTextFileRange(request: { path: string }) {
      const content = await readFile(request.path);
      const lines = content.split("\n");
      return {
        bytesRead: content.length,
        content,
        encoding: "utf8" as const,
        endLine: lines.length,
        hasMoreLines: false,
        path: request.path,
        revision: { id: "rev-1", sizeBytes: content.length },
        sizeBytes: content.length,
        startLine: 1,
        totalLines: lines.length,
        truncated: false,
      };
    },
  } as unknown as FileSystemPort;
}

function createPriorSessionStore(workspaceRoot: string, snippet: string): SessionStorePort {
  const priorId = "sess_prior_cache" as SessionId;
  const info = {
    id: priorId,
    projectID: "proj-cache",
    taskType: "interactive",
    slug: "prior",
    directory: workspaceRoot,
    title: "Connection pool architecture",
    version: "1",
    time: { created: 1, updated: 1 },
  } as SessionInfo;
  return {
    createSession: async (session) => session,
    updateSession: async () => undefined,
    saveMessage: async () => undefined,
    savePart: async () => undefined,
    saveParts: async () => undefined,
    updateMessage: async () => undefined,
    updatePart: async () => undefined,
    getSession: async (id) => (id === priorId ? info : null),
    listSessions: async () => [info],
    messages: async ({ sessionID }) =>
      sessionID === priorId
        ? [
            {
              info: {
                agent: "build",
                id: "msg_prior_1" as MessageId,
                role: "user",
                sessionID,
                time: { created: 1 },
              },
              parts: [
                {
                  id: "part_prior_1" as PartId,
                  messageID: "msg_prior_1" as MessageId,
                  sessionID,
                  text: snippet,
                  type: "text",
                },
              ],
            },
          ]
        : [],
  } as unknown as SessionStorePort;
}

for (const supportsMidConversationSystem of [true, false]) {
  test(`cross-turn overlays stay byte-for-byte pinned without polluting history or events (mcs=${supportsMidConversationSystem})`, async () => {
    const root = join(tmpdir(), `live-overlay-mcs-${supportsMidConversationSystem}`);
    const bigFileA = join(root, "nested-override", "large-a.ts");
    const bigFileB = join(root, "nested-override", "large-b.ts");
    const bigChunk = `${"const line = 'x'.repeat(200);\n".repeat(120)}`;
    const bigFileBody = `${bigChunk}`.repeat(
      Math.ceil((READ_CONTEXT_REVIEW_CHARACTERS * 0.65) / bigChunk.length),
    );
    let memoryBody = "User prefers strict connection pool timeouts.";
    let memoryReads = 0;
    const fsPort = createMemoryFs(
      async (path) => (path === "/memory/prefs.md" ? memoryBody : bigFileBody),
      () => {
        memoryReads += 1;
      },
    );
    const { runtime, model, storedEvents } = createMockRuntime(
      {
        workingDirectory: root,
        userInstructions: { workingDirectory: root },
        mode: "yolo",
        toolAllowlist: ["Read"],
        sessionRecall: { enabled: true },
      },
      undefined,
      undefined,
      {
        fileSystemPort: fsPort,
        sessionStore: createPriorSessionStore(root, "connection pool retry notes"),
        contextSourcePort: {
          inspectDirectoryInstructions: async ({ directory }: { directory: string }) =>
            directory.includes("nested-override")
              ? {
                  directory,
                  path: join(root, "nested-override", "AGENTS.md"),
                  status: "loaded" as const,
                  revision: "nested-v1",
                  content: "Nested override rule body",
                }
              : {
                  directory,
                  path: join(root, "AGENTS.md"),
                  status: "loaded" as const,
                  revision: "root-v1",
                  content: "Root workspace rule body",
                },
        } as never,
      },
    );
    runtime.memoryRoot = "/memory";
    Object.assign(model.properties, { supportsMidConversationSystem });

    const requests: ModelInputMessage[][] = [];
    model.streamText = async function* (request) {
      requests.push(request.messages.map((message) => ({ ...message })));
      if (requests.length === 1) {
        yield {
          type: "tool_call",
          toolCall: { id: "read-big-a", name: "Read", input: { file_path: bigFileA } },
        };
        yield {
          type: "tool_call",
          toolCall: { id: "read-big-b", name: "Read", input: { file_path: bigFileB } },
        };
        yield { type: "finish", finishReason: "tool-calls", usage: {} };
        return;
      }
      yield { type: "text_delta", text: `Reply #${requests.length}` };
      yield { type: "finish", finishReason: "stop", usage: {} };
    };

    await executeTurnCommand.call(runtime, "Inspect connection pool timeout settings");
    await executeTurnCommand.call(runtime, "Continue reviewing connection pool timeout settings");

    assert.equal(requests.length, 3);
    const turn1Step1 = requests[1]!;
    const turn2Step0 = requests[2]!;
    assert.deepEqual(
      stripCacheControl(turn2Step0.slice(0, turn1Step1.length)),
      stripCacheControl(turn1Step1),
      "Turn 2 Step 0 must preserve Turn 1's entire prefix byte-for-byte",
    );

    const turn2Serialized = JSON.stringify(turn2Step0);
    assert.equal(turn2Serialized.match(/Root workspace rule body/gu)?.length, 1);
    assert.equal(turn2Serialized.match(/Nested override rule body/gu)?.length, 1);
    assert.equal(
      turn2Serialized.match(/User prefers strict connection pool timeouts\./gu)?.length,
      1,
    );
    assert.equal(turn2Serialized.match(/connection pool retry notes/gu)?.length, 1);
    assert.equal(turn2Serialized.match(/Reading review:/gu)?.length, 1);
    assert.equal(memoryReads, 2, "Turn 2 still revalidates disk memory");

    const canonicalSerialized = JSON.stringify(
      runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    );
    assert.doesNotMatch(
      canonicalSerialized,
      /Root workspace rule body|Nested override rule body|User prefers strict connection pool|connection pool retry notes|Reading review:/u,
    );
    const modelRequestEvents = storedEvents.filter(
      (event) => event.type === SessionEventType.ModelRequest,
    );
    assert.doesNotMatch(
      JSON.stringify(modelRequestEvents),
      /Root workspace rule body|Nested override rule body|User prefers strict connection pool|connection pool retry notes|Reading review:/u,
    );
    assert.ok(
      modelRequestEvents.every((event) =>
        Boolean(
          (event.payload as { directoryInstructions?: unknown[] }).directoryInstructions?.length,
        ),
      ),
    );
  });
}

test("changed AGENTS.md revision and updated memory append cleanly at Turn 2 tail without breaking Turn 1 prefix", async () => {
  const root = join(tmpdir(), "live-overlay-incremental-updates");
  const targetFile = join(root, "nested-override", "app.ts");
  let ruleRevision = "root-v1";
  let ruleBody = "Root rule version 1";
  let nestedRevision = "nested-v1";
  let nestedBody = "Nested rule version 1";
  let memoryBody = "Connection pool uses strict timeout V1.";
  const fsPort = createMemoryFs(
    async (path) => (path === "/memory/prefs.md" ? memoryBody : "old"),
    () => {},
  );
  const { runtime, model, storedEvents } = createMockRuntime(
    {
      workingDirectory: root,
      userInstructions: { workingDirectory: root },
      mode: "yolo",
      toolAllowlist: ["Read", "Edit"],
    },
    undefined,
    undefined,
    {
      fileSystemPort: {
        ...fsPort,
        writeTextFile: async ({ path }: { path: string }) => ({
          path,
          bytesWritten: 3,
          revision: { id: "rev-2" },
        }),
      } as never,
      contextSourcePort: {
        inspectDirectoryInstructions: async ({ directory }: { directory: string }) =>
          directory.includes("nested-override")
            ? {
                directory,
                path: join(root, "nested-override", "AGENTS.md"),
                status: "loaded" as const,
                revision: nestedRevision,
                content: nestedBody,
              }
            : {
                directory,
                path: join(root, "AGENTS.md"),
                status: "loaded" as const,
                revision: ruleRevision,
                content: ruleBody,
              },
      } as never,
    },
  );
  runtime.memoryRoot = "/memory";
  runtime.readFileState.set(targetFile, {
    path: targetFile,
    content: "old",
    revisionId: "rev-1",
    isPartialView: false,
    readAt: new Date(),
  });

  const requests: ModelInputMessage[][] = [];
  let turnIndex = 0;
  model.streamText = async function* (request) {
    requests.push(request.messages.map((message) => ({ ...message })));
    if (turnIndex === 1 && requests.length === 1) {
      yield {
        type: "tool_call",
        toolCall: { id: "read-1", name: "Read", input: { file_path: targetFile } },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    if (turnIndex === 2 && requests.length === 3) {
      // Turn 2 Edit on unchanged nested-v1 must NOT defer.
      yield {
        type: "tool_call",
        toolCall: {
          id: "edit-2",
          name: "Edit",
          input: { file_path: targetFile, old_string: "old", new_string: "new" },
        },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    if (turnIndex === 3 && requests.length === 5) {
      // Turn 3 Edit after nested-v2 change MUST defer once.
      yield {
        type: "tool_call",
        toolCall: {
          id: "edit-3",
          name: "Edit",
          input: { file_path: targetFile, old_string: "new", new_string: "v3" },
        },
      };
      yield { type: "finish", finishReason: "tool-calls", usage: {} };
      return;
    }
    yield { type: "text_delta", text: `Done turn ${turnIndex}` };
    yield { type: "finish", finishReason: "stop", usage: {} };
  };

  turnIndex = 1;
  await executeTurnCommand.call(runtime, "Inspect connection pool timeout");

  // Mutate root rule and memory before Turn 2; keep nested-v1 unchanged.
  ruleRevision = "root-v2";
  ruleBody = "Root rule version 2";
  memoryBody = "Connection pool uses adaptive timeout V2.";
  turnIndex = 2;
  await executeTurnCommand.call(runtime, "Update connection pool timeout");

  const turn1Final = requests[1]!;
  const turn2First = requests[2]!;
  assert.deepEqual(
    stripCacheControl(turn2First.slice(0, turn1Final.length)),
    stripCacheControl(turn1Final),
  );
  const turn2Tail = JSON.stringify(turn2First.slice(turn1Final.length));
  assert.match(turn2Tail, /Root rule version 2/u);
  assert.match(turn2Tail, /Connection pool uses adaptive timeout V2\./u);
  const turn2Errors = storedEvents.filter((event) => event.type === SessionEventType.ToolCallError);
  assert.deepEqual(
    turn2Errors,
    [],
    "unchanged nested-v1 carried from Turn 1 does not defer Turn 2 Edit",
  );

  // Mutate nested rule before Turn 3: Edit must defer and surface nested-v2.
  nestedRevision = "nested-v2";
  nestedBody = "Nested rule version 2";
  turnIndex = 3;
  await executeTurnCommand.call(runtime, "Apply second edit");
  const deferErrors = storedEvents.filter(
    (event) =>
      event.type === SessionEventType.ToolCallError &&
      (event.payload as { error?: { type?: string } }).error?.type ===
        "directory_instructions_deferred",
  );
  assert.equal(deferErrors.length, 1);
  assert.match(JSON.stringify(requests.at(-1)), /Nested rule version 2/u);
});

test("full compact drops carried overlays without resurfacing them, and ephemeral overlays never carry over", async () => {
  const { runtime } = createMockRuntime();
  runtime.messageHistory.addUser("turn 1 prompt");
  const canonicalUser1 = runtime.messageHistory.borrowReadOnlyRuntimeEntries().at(-1)!;
  const mem1 = systemReminderAttachmentEntry("memory_recall", "old turn 1 memory");
  const dir1 = systemReminderAttachmentEntry("project_directory_rules", "old turn 1 rules");
  const prior = systemReminderAttachmentEntry("session_recall", "stable prior context");
  const restricted = systemReminderAttachmentEntry("session_recall", "restricted prior context");
  restricted.turnOnly = true;
  const noTools = systemReminderAttachmentEntry("zero_tool_turn", "tools unavailable");
  const gitCtx = systemReminderAttachmentEntry("git_context", "transient git branch");
  const wrapUp = systemReminderAttachmentEntry("turn_budget_wrapup", "final turn budget");
  const assistant1 = createRuntimeAssistantEntry("turn 1 answer");
  runtime.messageHistory.addEntries([assistant1]);

  captureLiveTurnOverlays(runtime, {
    historyRoundCount: 1,
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: [
        ...runtime.messageHistory.borrowReadOnlyRuntimeEntries().slice(0, -1),
        mem1,
        dir1,
        prior,
        restricted,
        noTools,
        gitCtx,
        wrapUp,
        assistant1,
      ],
      outputTokenContinuationCount: 0,
    },
  });

  runtime.messageHistory.addUser("turn 2 prompt");
  const hydrated = hydrateTurnRequestStateWithLiveOverlays(runtime);
  assert.ok(hydrated.entries.includes(mem1));
  assert.ok(hydrated.entries.includes(dir1));
  assert.ok(hydrated.entries.includes(prior));
  assert.equal(hydrated.entries.includes(restricted), false);
  assert.equal(hydrated.entries.includes(noTools), false);
  assert.equal(hydrated.entries.includes(gitCtx), false);
  assert.equal(hydrated.entries.includes(wrapUp), false);
  assert.ok(hydrated.carriedOverlayEntries?.has(mem1));
  assert.ok(hydrated.carriedOverlayEntries?.has(dir1));
  assert.equal(hydrated.entries.indexOf(mem1), hydrated.entries.indexOf(canonicalUser1) + 1);

  // Full compact replaces Turn 1 anchors: carried overlays drop, while a fresh current-turn overlay survives.
  const freshMem2 = systemReminderAttachmentEntry("memory_recall", "fresh turn 2 memory");
  const turnRequestState = {
    branchGeneration: runtime.branchGeneration,
    entries: [...hydrated.entries, freshMem2],
    carriedOverlayEntries: hydrated.carriedOverlayEntries,
    outputTokenContinuationCount: 0,
  };
  const compactSummary = createRuntimeUserEntry("compact summary");
  await withTurnRecallOverlaysDetached(turnRequestState, async () => {
    turnRequestState.entries = [compactSummary];
  });
  assert.deepEqual(turnRequestState.entries, [compactSummary, freshMem2]);

  // Branch generation bump or explicit clear invalidates carried overlays.
  runtime.branchGeneration += 1;
  assert.equal(hydrateTurnRequestStateWithLiveOverlays(runtime).carriedOverlayEntries, undefined);
  clearLiveTurnOverlays(runtime);
});
