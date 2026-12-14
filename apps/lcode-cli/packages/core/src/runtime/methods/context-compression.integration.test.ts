import assert from "node:assert/strict";
import test from "node:test";
import { CompactPhase, SessionEventType, createSessionId } from "../deps.js";
import type { SessionStorePort } from "../deps.js";
import { createRuntimeToolResultEntry, MessageHistoryImpl } from "../../agent/message-history.js";
import { READ_FILE_STATE_METADATA_SCHEMA_VERSION } from "../../tool/read-file-state-metadata.js";
import { addReadLineNumbers } from "../../tool/read-file-state.js";
import type { ReadFileStateEntry } from "../../tool/types.js";
import {
  buildProviderRequestMessages,
  maybeLocalMicrocompactRuntimeEntries,
  restoreMicrocompactRuntimeEntries,
} from "../helpers/index.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { compactActiveConversation } from "./compact-active.js";
import { estimateCurrentModelInputTokens } from "./compact.js";
import { microcompactIfNeeded, resolveLocalMicrocompactConfig } from "./microcompact.js";
import type { TurnRequestState } from "./turn-loop-state.js";
import type { AgentRuntimeControlApi } from "../agent-runtime-control-api.js";

test("C06 microcompact replays only matching originals and is idempotent", () => {
  const history = new MessageHistoryImpl();
  for (let i = 0; i < 9; i++) {
    history.addAssistant("inspect", [{ id: `call-${i}`, name: "Bash", input: {} }]);
    history.addToolResult(`call-${i}`, "Bash", "output\n".repeat(1000), true);
  }
  const entries = history.borrowReadOnlyRuntimeEntries();
  const live = maybeLocalMicrocompactRuntimeEntries({
    entries,
    sessionId: "sess_fixture",
    config: { thresholdTokens: 1 },
  });
  const batches = [live.archived!];
  const restored = restoreMicrocompactRuntimeEntries({
    entries,
    sessionId: "sess_fixture",
    batches,
  });
  assert.deepEqual(restored, live.entries);
  assert.equal(
    restoreMicrocompactRuntimeEntries({
      entries: restored,
      sessionId: "sess_fixture",
      batches,
    }),
    restored,
  );
  assert.equal(
    restoreMicrocompactRuntimeEntries({
      entries,
      sessionId: "sess_fixture",
      batches: [live.archived!.map((item) => ({ ...item, contentHash: "0".repeat(64) }))],
    }),
    entries,
  );
});

test("C01 a normal short turn adds no compaction model request", async () => {
  let calls = 0;
  const { runtime, storedEvents } = createMockRuntime(
    { compact: { enabled: true } },
    async function* () {
      calls++;
      yield { type: "text_start", id: "answer" };
      yield { type: "text_delta", id: "answer", text: "Short task completed" };
      yield { type: "text_end", id: "answer" };
      yield { type: "finish", finishReason: "stop", usage: { inputTokens: 10, outputTokens: 3 } };
    },
  );
  try {
    await runtime.executeTurn("Reply briefly");
    assert.equal(calls, 1);
    assert.equal(
      storedEvents.some((event) => event.type === SessionEventType.CompactStarted),
      false,
    );
  } finally {
    await (runtime as unknown as AgentRuntimeControlApi).closeBrowserSession();
  }
});

test("cold folding locates the original when a later result reuses its call ID", () => {
  const history = new MessageHistoryImpl();
  const body = "original match\n".repeat(1000);
  for (const [id, content] of [
    ["reused", body],
    ["recent", "ok"],
  ] as const) {
    history.addAssistant("", [{ id, name: "Grep", input: {} }]);
    history.addToolResult(id, "Grep", content, true);
  }
  const live = maybeLocalMicrocompactRuntimeEntries({
    entries: history.borrowReadOnlyRuntimeEntries(),
    config: { thresholdTokens: 1, keepRecentToolResults: 1 },
    sessionId: "sess_fixture",
  });
  history.addAssistant("", [{ id: "reused", name: "Grep", input: {} }]);
  history.addToolResult("reused", "Grep", "different result", true);
  const replayed = restoreMicrocompactRuntimeEntries({
    entries: history.borrowReadOnlyRuntimeEntries(),
    batches: [live.archived!],
    sessionId: "sess_fixture",
  });
  assert.deepEqual(replayed[1], live.entries[1]);
  const latest = replayed.at(-1);
  assert.equal(latest?.kind !== "attachment" && latest?.message.content, "different result");
  history.addAssistant("legacy usage", undefined, undefined, undefined, {
    input: 24,
    output: 5,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  });
  const restricted = restoreMicrocompactRuntimeEntries({
    entries: history.borrowReadOnlyRuntimeEntries(),
    batches: [live.archived!],
    sessionId: "sess_fixture",
    applyArchives: false,
  });
  const original = restricted[1];
  const anchor = restricted.at(-1);
  assert.equal(original?.kind !== "attachment" && original?.message.content, body);
  assert.equal(anchor?.kind !== "attachment" && anchor?.tokens?.input, 0);
});

test("one oversized archive call ID leaves the eligible part of the batch recoverable", () => {
  const entries = new MessageHistoryImpl();
  const eligible = "a".repeat(512);
  const oversized = "b".repeat(513);
  const body = "fixture evidence\n".repeat(600);
  for (const id of [eligible, oversized, "recent"]) {
    entries.addAssistant("", [{ id, name: "Grep", input: {} }]);
    entries.addToolResult(id, "Grep", id === "recent" ? "done" : body, true);
  }
  const input = {
    entries: entries.borrowReadOnlyRuntimeEntries(),
    sessionId: "sess_fixture",
  };
  const live = maybeLocalMicrocompactRuntimeEntries({
    ...input,
    config: { thresholdTokens: 1, keepRecentToolResults: 1 },
  });
  assert.deepEqual(
    live.archived?.map(({ toolCallId }) => toolCallId),
    [eligible],
  );
  assert.equal(live.entries[3], input.entries[3]);
  assert.deepEqual(
    restoreMicrocompactRuntimeEntries({ ...input, batches: [live.archived!] }),
    live.entries,
  );
});

test("a capacity-safe step does not build the folding index", () => {
  const toolResult = createRuntimeToolResultEntry("call-safe", "Grep", "ok", false);
  let inspected = 0;
  Object.defineProperty(toolResult, "protectToolResult", {
    get: () => {
      inspected++;
      return undefined;
    },
  });
  const entries = [toolResult];
  const result = maybeLocalMicrocompactRuntimeEntries({
    entries,
    sessionId: "sess_fixture",
    config: { thresholdTokens: 100_000 },
  });
  assert.equal(result.entries, entries);
  assert.equal(inspected, 0);
});

test("microcompact leaves a short answer inline in the same batch as a large archived log", () => {
  const history = new MessageHistoryImpl();
  for (const [id, body] of [
    ["small", "OK"],
    ["large", "detailed log\n".repeat(1_000)],
    ["recent", "done"],
  ]) {
    history.addAssistant("Inspect", [{ id: id!, name: "Grep", input: {} }]);
    history.addToolResult(id!, "Grep", body!, true);
  }
  const result = maybeLocalMicrocompactRuntimeEntries({
    entries: history.toRuntimeEntries(),
    sessionId: "sess_fixture",
    config: { thresholdTokens: 1, keepRecentToolResults: 1 },
  });
  assert.deepEqual(result.payload?.clearedToolCallIds, ["large"]);
  assert.equal(
    result.entries[1]?.kind !== "attachment" && result.entries[1]?.message.content,
    "OK",
  );
});

test("microcompact keeps unavailable archives readable and replays folded Read state on resume", async () => {
  const storedBatches: NonNullable<
    ReturnType<typeof maybeLocalMicrocompactRuntimeEntries>["archived"]
  >[] = [];
  const { runtime, model, storedEvents } = createMockRuntime(
    { compact: { microcompact: { thresholdTokens: 1, keepRecentToolResults: 1 } } },
    undefined,
    createSessionId(),
    {
      sessionStore: {
        saveSessionEntry: async (entry) => {
          storedBatches.push((entry.data as { archived: (typeof storedBatches)[number] }).archived);
        },
        sessionEntries: async () => [],
      } as SessionStorePort,
    },
  );
  const read: ReadFileStateEntry = {
    path: "/fixture/code.ts",
    revisionId: "rev-a",
    content: "const fixture = true;\n".repeat(800).trimEnd(),
    readAt: new Date(100),
    isPartialView: false,
  };
  runtime.messageHistory.addAssistant("Inspect", [
    { id: "first", name: "Read", input: { file_path: read.path } },
  ]);
  const readFileState = {
    schemaVersion: READ_FILE_STATE_METADATA_SCHEMA_VERSION,
    tool: "Read" as const,
    path: read.path,
    content: read.content,
    revisionId: "rev-a",
    isPartialView: false,
    readAtMs: 100,
    mtimeMs: 100,
    sizeBytes: read.content.length,
  };
  const completed = createRuntimeToolResultEntry(
    "first",
    "Read",
    addReadLineNumbers({ content: read.content, startLine: 1 }),
    false,
    { readFileState },
  );
  assert.equal(completed.readFile?.lineCount, 800);
  assert.equal(
    createRuntimeToolResultEntry("unchanged", "Read", "file unchanged", false, { readFileState })
      .readFile,
    undefined,
  );
  runtime.messageHistory.addEntries([completed]);
  runtime.messageHistory.addAssistant("Check", [{ id: "recent", name: "Bash", input: {} }]);
  runtime.messageHistory.addToolResult("recent", "Bash", "recent evidence", true);
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const state: TurnRequestState = {
    entries,
    branchGeneration: runtime.branchGeneration,
    outputTokenContinuationCount: 0,
  };
  const step = { model, modelStepIndex: 1, phase: CompactPhase.MidTurn, turnRequestState: state };
  runtime.readFileState.set("read", read);
  await microcompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, step);
  assert.equal(state.entries, entries);
  assert.equal(runtime.readFileState.get("read")?.needsContentReplay, undefined);

  await microcompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
    ...step,
    archiveReadAvailable: true,
  });
  assert.equal(runtime.readFileState.get("read")?.needsContentReplay, true);
  assert.equal(runtime.readFileState.get("read")?.revisionId, "rev-a");
  const restoredReadState = new Map([["read", read]]);
  assert.deepEqual(
    restoreMicrocompactRuntimeEntries({
      entries,
      sessionId: runtime.sessionId,
      batches: storedBatches,
      readFileState: restoredReadState,
    }),
    state.entries,
  );
  assert.deepEqual(restoredReadState.get("read"), runtime.readFileState.get("read"));
  assert.equal(
    storedEvents.filter((event) => event.type === SessionEventType.MicrocompactBoundary).length,
    1,
  );
  assert.equal(completed.readFile?.revisionId, "rev-a");
});

for (const variant of ["length", "unclosed", "empty", "cancelled"] as const) {
  test(`C05 ${variant} summary never replaces history or publishes a successful boundary`, async () => {
    const controller = new AbortController();
    const { runtime, model, storedEvents } = createMockRuntime({}, async function* () {
      const text =
        variant === "empty"
          ? " "
          : variant === "unclosed"
            ? "<summary>partial"
            : "Complete fixture state";
      yield { type: "text_start", id: "summary" };
      yield { type: "text_delta", id: "summary", text };
      yield { type: "text_end", id: "summary" };
      if (variant === "cancelled") controller.abort();
      yield { type: "finish", finishReason: variant === "length" ? "length" : "stop", usage: {} };
    });
    runtime.messageHistory.addUser("Keep provider and reasoning unchanged");
    runtime.messageHistory.addAssistant("Original work in progress");
    const before = JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
    let committed = false;
    runtime.persistCompactSummary = async () => {
      committed = true;
    };
    await assert.rejects(
      compactActiveConversation.call(runtime, undefined, runtime.rootTraceContext, [], {
        model,
        abortSignal: controller.signal,
      }),
    );
    assert.equal(committed, false);
    assert.equal(JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()), before);
    assert.equal(
      storedEvents.some((event) => event.type === SessionEventType.CompactBoundary),
      false,
    );
    assert.equal(
      storedEvents.some((event) => event.type === SessionEventType.CompactCompleted),
      false,
    );
  });
}

test("C01 summary uses existing history without initializing MCP or declaring business tools", async () => {
  const { runtime, model } = createMockRuntime();
  runtime.messageHistory.addUser("Active requirement");
  runtime.messageHistory.addAssistant("Existing evidence");
  runtime.initializeMcp = async () => {
    throw new Error("Unexpected MCP initialization");
  };
  const stream = model.streamText;
  let requests = 0;
  model.streamText = function (input) {
    requests++;
    assert.deepEqual(input.tools, []);
    return stream(input);
  };
  await compactActiveConversation.call(runtime, undefined, runtime.rootTraceContext, [], { model });
  assert.equal(requests, 1);
});

test("C03 microcompact persistence failure leaves canonical history untouched and the turn can continue", async () => {
  const { runtime, model } = createMockRuntime(
    { compact: { microcompact: { thresholdTokens: 1 } } },
    undefined,
    createSessionId(),
    {
      sessionStore: {
        saveSessionEntry: async () => {
          throw new Error("Synthetic persistence failure");
        },
        sessionEntries: async () => [],
      } as SessionStorePort,
    },
  );
  for (let i = 0; i < 9; i++) {
    runtime.messageHistory.addAssistant("inspect", [{ id: `call-${i}`, name: "Bash", input: {} }]);
    runtime.messageHistory.addToolResult(`call-${i}`, "Bash", "output\n".repeat(1000), true);
  }
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const before = JSON.stringify(entries);
  const state: TurnRequestState = {
    entries,
    branchGeneration: runtime.branchGeneration,
    outputTokenContinuationCount: 0,
  };
  await microcompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
    archiveReadAvailable: true,
    model,
    modelStepIndex: 1,
    phase: CompactPhase.MidTurn,
    turnRequestState: state,
  });
  assert.equal(JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()), before);
  assert.equal(state.entries, entries);
});

test("C03 clearing old output invalidates subsequent usage anchors without mutating originals", () => {
  const history = new MessageHistoryImpl();
  for (let i = 0; i < 9; i++) {
    history.addAssistant(
      "inspect",
      [{ id: `call-${i}`, name: "Bash", input: {} }],
      undefined,
      undefined,
      i === 8
        ? { input: 500_000, output: 1, total: 500_001, reasoning: 0, cache: { read: 0, write: 0 } }
        : undefined,
    );
    history.addToolResult(`call-${i}`, "Bash", "output\n".repeat(1000), true);
  }
  const original = history.borrowReadOnlyRuntimeEntries();
  const result = maybeLocalMicrocompactRuntimeEntries({
    entries: original,
    sessionId: "sess_fixture",
    config: { thresholdTokens: 1 },
  });
  assert.equal(result.decision.reason, "applied");
  const projected = buildProviderRequestMessages({
    entries: result.entries,
    applyCacheControl: false,
  });
  assert.ok(estimateCurrentModelInputTokens(projected.messages, projected.sourceEntries) < 100_000);
  const anchor = original.at(-2)!;
  assert.ok(anchor.kind !== "attachment" && anchor.tokens?.input === 500_000);
});

test("microcompact folds older BashBatch and Outline results and caps default threshold at 240K under large workingContextTokens", () => {
  const autoDerived = resolveLocalMicrocompactConfig({
    contextWindow: 1_000_000,
    workingContextTokens: 872_000,
  });
  assert.equal(autoDerived.thresholdTokens, 240_000);

  const explicitOverride = resolveLocalMicrocompactConfig({
    contextWindow: 1_000_000,
    workingContextTokens: 872_000,
    microcompact: { thresholdTokens: 500_000 },
  });
  assert.equal(explicitOverride.thresholdTokens, 500_000);

  const history = new MessageHistoryImpl();
  for (let i = 0; i < 8; i++) {
    const toolName = i % 2 === 0 ? "BashBatch" : "Outline";
    history.addAssistant("inspect", [{ id: `b-${i}`, name: toolName, input: { step: i } }]);
    history.addToolResult(`b-${i}`, toolName, `symbol_or_batch_line_${i}\n`.repeat(1200), true);
  }
  const result = maybeLocalMicrocompactRuntimeEntries({
    entries: history.borrowReadOnlyRuntimeEntries(),
    sessionId: "sess_fixture",
    config: { thresholdTokens: 1, keepRecentToolResults: 2 },
  });
  assert.equal(result.decision.reason, "applied");
  assert.deepEqual(result.payload?.clearedToolCallIds, ["b-0", "b-1", "b-2", "b-3", "b-4", "b-5"]);
});
