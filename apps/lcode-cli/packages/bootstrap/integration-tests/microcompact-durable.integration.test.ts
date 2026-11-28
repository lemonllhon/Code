import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, realpath, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createSqliteSessionStore } from "@lcode/adapters";
import {
  createMessageId,
  createPartId,
  createProjectId,
  createSessionId,
  createToolCallId,
  createTraceId,
  CompactPhase,
  EditErrorCode,
  type MessageId,
} from "@lcode/contracts";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import { cancelIdleBackgroundCompact } from "../../core/src/runtime/methods/compact-background-idle.js";
import { executeTurnCommand } from "../../core/src/runtime/methods/turn.js";
import { buildProviderRequestMessages } from "../../core/src/runtime/helpers/provider-request-messages.js";
import { estimateCurrentModelInputTokens } from "../../core/src/runtime/methods/compact.js";
import { NodeFileSystemAdapter } from "@lcode/adapters/fs";
import { readToolEntry } from "../../core/src/tool/handlers/read.js";
import { editToolEntry } from "../../core/src/tool/handlers/edit.js";
import type { ToolExecutionContext } from "../../core/src/tool/types.js";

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
  const otherId = createToolCallId("other-old-result");
  const body = "durable evidence\n".repeat(1_000);
  const otherBody = "second durable evidence\n".repeat(400);
  const anchors: MessageId[] = [];
  const saveResult = async (id: typeof callId, output: string) => {
    const messageID = createMessageId();
    anchors.push(messageID);
    const time = Date.now();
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
  };
  await saveResult(callId, body);
  await saveResult(otherId, otherBody);
  await saveResult(createToolCallId("recent"), "ok");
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
  await saveResult(callId, "later result with the same call ID");
  store.close();
  store = createSqliteSessionStore({ dbPath });
  let { runtime: cold, model: coldModel } = makeRuntime();
  await cold.resumeFromStore();
  cancelIdleBackgroundCompact(cold);
  assert.deepEqual(visible(cold), folded);
  const repeated = cold.messageHistory
    .borrowReadOnlyRuntimeEntries()
    .findLast((entry) => entry.kind !== "attachment" && entry.message.toolCallId === callId);
  assert.equal(
    repeated?.kind !== "attachment" && repeated?.message.content,
    "later result with the same call ID",
  );
  await cold.resumeFromStore();
  cancelIdleBackgroundCompact(cold);
  assert.deepEqual(visible(cold), folded);
  const restricted = makeRuntime(["Read"]).runtime;
  await restricted.resumeFromStore();
  cancelIdleBackgroundCompact(restricted);
  const original = visible(restricted);
  assert.ok(original && original.kind !== "attachment");
  assert.equal(original.message.content, body);
  await executeTurnCommand.call(cold, "Use the accessible archive projection");
  cancelIdleBackgroundCompact(cold);
  const afterAccessible = makeRuntime().runtime;
  await afterAccessible.resumeFromStore();
  cancelIdleBackgroundCompact(afterAccessible);
  const anchor = afterAccessible.messageHistory.borrowReadOnlyRuntimeEntries().at(-1);
  assert.ok(anchor && anchor.kind !== "attachment" && anchor.archiveUsageSignature);
  const projected = buildProviderRequestMessages({
    entries: afterAccessible.messageHistory.borrowReadOnlyRuntimeEntries(),
  });
  assert.equal(estimateCurrentModelInputTokens(projected.messages, projected.sourceEntries), 12);
  const persistedAnchors = await store.messages({ sessionID: sessionId });
  const recordedAnchor = persistedAnchors.findLast((entry) => entry.info.role === "assistant");
  assert.equal(recordedAnchor?.info.role === "assistant" && recordedAnchor.info.tokens.input, 10);

  await executeTurnCommand.call(restricted, "Continue with restored originals");
  cancelIdleBackgroundCompact(restricted);
  const estimate = (rt: typeof runtime) => {
    const view = buildProviderRequestMessages({
      entries: rt.messageHistory.borrowReadOnlyRuntimeEntries(),
    });
    return estimateCurrentModelInputTokens(view.messages, view.sourceEntries);
  };
  assert.equal(estimate(restricted), 12);
  store.close();
  store = createSqliteSessionStore({ dbPath });
  const { runtime: reopened, model: reopenedModel } = makeRuntime(["Read"]);
  await reopened.resumeFromStore();
  cancelIdleBackgroundCompact(reopened);
  assert.equal(estimate(reopened), 12);
  reopened.config.compact = { enabled: false };
  reopenedModel.properties.contextWindow = 4_700;
  const reopenedStream = reopenedModel.streamText;
  reopenedModel.streamText = (request) => {
    const maxOutputTokens = request.options?.maxOutputTokens;
    assert.ok(maxOutputTokens !== undefined && maxOutputTokens > 3500 && maxOutputTokens < 3700);
    assert.equal(request.messages.find((message) => message.toolCallId === callId)?.content, body);
    return reopenedStream(request);
  };
  await executeTurnCommand.call(reopened, "Continue after reopening");
  const enabledAgain = makeRuntime().runtime;
  await enabledAgain.resumeFromStore();
  cancelIdleBackgroundCompact(enabledAgain);
  const changedView = buildProviderRequestMessages({
    entries: enabledAgain.messageHistory.borrowReadOnlyRuntimeEntries(),
  });
  const originalAnchor = changedView.sourceEntries.at(-1);
  assert.ok(originalAnchor && originalAnchor.kind !== "attachment");
  assert.equal(originalAnchor.tokens?.input, 0);
  ({ runtime: cold, model: coldModel } = makeRuntime());
  await cold.resumeFromStore();
  cancelIdleBackgroundCompact(cold);

  const stream = coldModel.streamText;
  let requests = 0;
  let archiveReads = 0;
  const readMessages = store.messages.bind(store);
  t.mock.method(store, "messages", async (input: Parameters<typeof readMessages>[0]) => {
    if (new Error().stack?.includes("restoreArchiveOriginalsForTurn")) {
      archiveReads++;
      if (archiveReads === 1) throw new Error("fixture snapshot read failed");
      if (archiveReads === 2) {
        const messages = await readMessages(input);
        return messages.map((message) => ({
          ...message,
          parts: message.parts.filter((part) => part.type !== "tool" || part.callID !== otherId),
        }));
      }
    }
    return readMessages(input);
  });
  coldModel.streamText = function (request) {
    requests++;
    assert.equal(
      request.tools?.some((tool) => tool.name === "ReadSessionContext"),
      requests === 3,
    );
    const content = request.messages.find((message) => message.toolCallId === callId)?.content;
    const other = request.messages.find((message) => message.toolCallId === otherId)?.content;
    if (requests === 1) {
      assert.match(String(content), /temporarily unavailable/u);
      assert.doesNotMatch(String(content), /ReadSessionContext/u);
      assert.match(String(content), /durable evidence/u);
    } else if (requests === 2) {
      assert.equal(content, body);
      assert.match(String(other), /temporarily unavailable/u);
      assert.doesNotMatch(String(other), /ReadSessionContext/u);
      const maxOutputTokens = request.options?.maxOutputTokens;
      assert.ok(maxOutputTokens !== undefined && maxOutputTokens < 4096);
    } else {
      assert.equal(content, body);
      assert.match(String(other), /ReadSessionContext/u);
    }
    return stream(request);
  };
  await executeTurnCommand.call(cold, "Continue this fixture", undefined, {
    toolDisallowlist: ["ReadSessionContext"],
  });
  cancelIdleBackgroundCompact(cold);
  coldModel.properties.contextWindow = 9_000;
  cold.config.compact = { enabled: false };
  await executeTurnCommand.call(cold, "Retry after storage recovered", undefined, {
    toolDisallowlist: ["ReadSessionContext"],
  });
  cancelIdleBackgroundCompact(cold);
  await executeTurnCommand.call(cold, "Read archives again");
  cancelIdleBackgroundCompact(cold);
  assert.equal(requests, 3);
  assert.equal(archiveReads, 2);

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

test("output continuation survives an incompatible native window", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-native-continuation-"));
  const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  t.after(async () => {
    store.close();
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const id = createSessionId();
  const { runtime, model, storedEvents } = createMockRuntime({}, undefined, id, {
    sessionStore: store,
  });
  await store.createSession({
    id,
    projectID: createProjectId(),
    slug: "fixture",
    directory: process.cwd(),
    title: "Fixture",
    version: "test",
  });
  const original = createMessageId();
  await store.saveMessage({
    id: original,
    sessionID: id,
    role: "user",
    agent: "fixture",
    time: { created: 1 },
  });
  await store.savePart({
    id: createPartId(),
    sessionID: id,
    messageID: original,
    type: "text",
    text: "Durable facts",
  });
  const scopeKey = "a".repeat(64);
  const capability = {
    status: "supported",
    protocol: "openai-responses",
    scopeKey,
  } as const;
  Object.assign(model, { nativeCompactionCapability: capability });
  model.compact = async () => {
    throw new Error("Fixture should reuse its existing window");
  };
  runtime.messageHistory.replaceMessages([
    {
      message: { role: "user", content: "Original native window" },
      metadata: {
        source: "legacy_synthetic",
        compactProvenance: "summary",
        nativeWindow: {
          protocol: "openai-responses",
          version: 1,
          scopeKey,
          modelId: model.modelId,
          requestShapeHash: "b".repeat(64),
          payload: "[]",
        },
      },
    },
  ]);
  let requests = 0;
  model.streamText = async function* (request) {
    const first = ++requests === 1;
    if (!first) {
      const visible = request.messages.map(({ content }) => String(content));
      assert.ok(visible.includes("Durable facts"));
      assert.ok(visible.includes("partial report"));
      assert.equal(visible.filter((content) => content.includes("Resume directly")).length, 1);
      assert.match(visible.at(-1)!, /Resume directly/u);
    }
    yield { type: "text_start", id: "answer" };
    yield { type: "text_delta", id: "answer", text: first ? "partial report" : "completed" };
    yield { type: "text_end", id: "answer" };
    if (first)
      Object.assign(model, {
        nativeCompactionCapability: { ...capability, scopeKey: "c".repeat(64) },
      });
    yield { type: "finish", finishReason: first ? "length" : "stop", usage: {} };
  };
  await executeTurnCommand.call(runtime, "Finish the report");
  assert.equal(requests, 2);
  assert.doesNotMatch(JSON.stringify(await store.messages({ sessionID: id })), /Resume directly/u);
  for (const event of storedEvents.filter((entry) => entry.type === "model_request"))
    assert.doesNotMatch(JSON.stringify(event.payload), /Resume directly/u);
});

test("real Read cache detects same-size writes with a preserved modification time", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-read-revision-"));
  t.after(async () => {
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });
  const path = join(root, "content.txt");
  const fileSystemPort = new NodeFileSystemAdapter();
  const context: ToolExecutionContext = {
    fileSystemPort,
    workspaceRoot: root,
    workingDirectory: root,
    abortSignal: new AbortController().signal,
    readFileState: new Map(),
    toolCallId: "read-fixture",
    traceId: createTraceId(),
    sessionId: createSessionId(),
  };
  const read = () => readToolEntry.handler({ file_path: path }, context);
  const preservedMtime = new Date("2024-01-01T00:00:00Z");
  await writeFile(path, "first");
  await utimes(path, preservedMtime, preservedMtime);
  assert.match(JSON.stringify(await read()), /first/u);
  assert.match(JSON.stringify(await read()), /file_unchanged/u);
  const before = await fileSystemPort.readTextFile({ path });
  await writeFile(path, "other");
  await utimes(path, preservedMtime, preservedMtime);
  await assert.rejects(
    fileSystemPort.writeTextFile({ path, content: "stale", expectedRevision: before.revision }),
    /changed since it was read/u,
  );
  assert.match(JSON.stringify(await read()), /other/u);

  const range = { file_path: path, offset: 1, limit: 1 };
  await writeFile(path, "flag=on guard=YES\nkeep");
  await utimes(path, preservedMtime, preservedMtime);
  await readToolEntry.handler(range, context);
  await writeFile(path, "flag=on guard=OFF\nkeep");
  await utimes(path, preservedMtime, preservedMtime);
  const edit = { file_path: path, old_string: "flag=on", new_string: "flag=up" };
  assert.match(
    JSON.stringify(await editToolEntry.handler(edit, context)),
    new RegExp(`"errorCode":${EditErrorCode.STALE_FILE}`),
  );
  assert.equal(await readFile(path, "utf8"), "flag=on guard=OFF\nkeep");
  assert.match(JSON.stringify(await readToolEntry.handler(range, context)), /guard=OFF/u);
  await editToolEntry.handler(edit, context);
  assert.equal(await readFile(path, "utf8"), "flag=up guard=OFF\nkeep");
});
