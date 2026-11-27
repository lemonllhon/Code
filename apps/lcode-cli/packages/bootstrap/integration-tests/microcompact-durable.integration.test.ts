import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createSqliteSessionStore } from "@lcode/adapters";
import {
  createMessageId,
  createPartId,
  createProjectId,
  createSessionId,
  createToolCallId,
  CompactPhase,
  type MessageId,
} from "@lcode/contracts";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import { cancelIdleBackgroundCompact } from "../../core/src/runtime/methods/compact-background-idle.js";
import { executeTurnCommand } from "../../core/src/runtime/methods/turn.js";

test("lightweight folding survives SQLite reopen and preserves the original when the archive reader is disabled", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-micro-durable-"));
  const dbPath = join(root, "session.db");
  let store = createSqliteSessionStore({ dbPath });
  t.after(async () => {
    store.close();
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const sessionId = createSessionId();
  const parent = {
    id: sessionId,
    projectID: createProjectId(),
    slug: "fixture",
    directory: process.cwd(),
    title: "Fixture",
    version: "test",
  };
  await store.createSession(parent);
  const userMessageId = createMessageId();
  await store.saveMessage({
    id: userMessageId,
    sessionID: sessionId,
    role: "user",
    agent: "fixture",
    time: { created: Date.now() },
  });
  await store.savePart({
    id: createPartId(),
    messageID: userMessageId,
    sessionID: sessionId,
    type: "text",
    text: "Inspect fixtures",
  });
  const makeRuntime = (toolAllowlist = ["ReadSessionContext"], id = sessionId) =>
    createMockRuntime(
      {
        toolAllowlist,
        compact: { enabled: true, microcompact: { thresholdTokens: 1, keepRecentToolResults: 1 } },
      },
      undefined,
      id,
      { sessionStore: store },
    );
  const callId = createToolCallId("old-result");
  const body = "durable evidence\n".repeat(1_000);
  const anchors: MessageId[] = [];
  for (const [index, id, output] of [
    [0, callId, body],
    [1, createToolCallId("recent"), "ok"],
  ] as const) {
    const messageID = createMessageId();
    anchors.push(messageID);
    const time = Date.now() + 1_000 + index;
    await store.saveMessage({
      id: messageID,
      sessionID: sessionId,
      role: "assistant",
      agent: "fixture",
      parentID: userMessageId,
      mode: "build",
      cost: 0,
      finish: "stop",
      path: { cwd: process.cwd(), root: process.cwd() },
      time: { created: time, completed: time },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    });
    await store.savePart({
      id: createPartId(),
      messageID,
      sessionID: sessionId,
      type: "tool",
      tool: "Grep",
      callID: id,
      state: {
        status: "completed",
        input: {},
        output,
        title: "Grep",
        metadata: {},
        time: { start: time, end: time },
      },
    });
  }
  const { runtime, model } = makeRuntime();
  await runtime.resumeFromStore();
  cancelIdleBackgroundCompact(runtime);
  const state = {
    entries: runtime.messageHistory.toRuntimeEntries(),
    branchGeneration: runtime.branchGeneration,
    outputTokenContinuationCount: 0,
  };
  await runtime.microcompactIfNeeded(runtime.rootTraceContext, [], undefined, {
    model,
    phase: CompactPhase.PreRequest,
    modelStepIndex: 0,
    turnRequestState: state,
    archiveReadAvailable: true,
  });
  const visible = (rt: typeof runtime) =>
    rt.messageHistory
      .toRuntimeEntries()
      .find((entry) => entry.kind !== "attachment" && entry.message.toolCallId === callId);
  const folded = visible(runtime);
  assert.ok(folded && folded.kind !== "attachment");
  assert.match(String(folded.message.content), /Archived tool result/u);
  store.close();
  store = createSqliteSessionStore({ dbPath });
  const { runtime: cold, model: coldModel } = makeRuntime();
  await cold.resumeFromStore();
  cancelIdleBackgroundCompact(cold);
  assert.deepEqual(visible(cold), folded);
  await cold.resumeFromStore();
  cancelIdleBackgroundCompact(cold);
  assert.deepEqual(visible(cold), folded);
  const restricted = makeRuntime(["Read"]).runtime;
  await restricted.resumeFromStore();
  cancelIdleBackgroundCompact(restricted);
  const original = visible(restricted);
  assert.ok(original && original.kind !== "attachment");
  assert.equal(original.message.content, body);
  const stream = coldModel.streamText;
  let requests = 0;
  coldModel.streamText = function (request) {
    requests++;
    assert.equal(
      request.tools?.some((tool) => tool.name === "ReadSessionContext"),
      false,
    );
    assert.equal(request.messages.find((message) => message.toolCallId === callId)?.content, body);
    return stream(request);
  };
  await executeTurnCommand.call(cold, "Continue this fixture", undefined, {
    toolDisallowlist: ["ReadSessionContext"],
  });
  cancelIdleBackgroundCompact(cold);
  assert.equal(requests, 1);

  const childId = createSessionId();
  const childUserId = createMessageId();
  const childMessageId = createMessageId();
  const parentRecord = (await store.messages({ sessionID: sessionId })).find(
    (message) => message.info.id === anchors[0],
  )!;
  assert.equal(parentRecord.info.role, "assistant");
  await store.commitForkBundle({
    child: { ...parent, id: childId, parentID: sessionId },
    messages: [
      {
        info: {
          id: childUserId,
          sessionID: childId,
          role: "user",
          agent: "fixture",
          time: { created: 1 },
        },
        parts: [
          {
            id: createPartId(),
            messageID: childUserId,
            sessionID: childId,
            type: "text",
            text: "Inspect fixtures",
          },
        ],
      },
      {
        info: {
          ...parentRecord.info,
          id: childMessageId,
          sessionID: childId,
          parentID: childUserId,
        },
        parts: parentRecord.parts.map((part) => ({
          ...part,
          id: createPartId(),
          messageID: childMessageId,
          sessionID: childId,
        })),
      },
    ],
    entries: [],
    commandFact: {
      parentSessionId: sessionId,
      sourceCommandId: "fork-fixture",
      ack: {
        commandId: "fork-fixture",
        status: "accepted",
        revisionAtDecision: 0,
        result: { type: "forkSession", sessionId: childId, workspacePath: parent.directory },
      },
      metadata: {},
    },
  });
  const child = makeRuntime(undefined, childId).runtime;
  await child.resumeFromStore();
  cancelIdleBackgroundCompact(child);
  const inherited = visible(child);
  assert.ok(inherited && inherited.kind !== "attachment");
  assert.equal(inherited.message.content, body);

  await store.updateSession({
    id: sessionId,
    revert: {
      messageID: anchors[1]!,
      branchGeneration: 1,
      kind: "conversation_rewind",
      targetMessageID: anchors[1],
      branchCutAfterMessageID: anchors[1],
      keptMessageIDs: [userMessageId, anchors[0]!],
    },
  });
  const rewound = makeRuntime().runtime;
  await rewound.resumeFromStore();
  cancelIdleBackgroundCompact(rewound);
  const kept = visible(rewound);
  assert.ok(kept && kept.kind !== "attachment");
  assert.equal(kept.message.content, body);
});
