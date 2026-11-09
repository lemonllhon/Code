import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEvent } from "../deps.js";
import {
  CompactPhase,
  CompactTrigger,
  SessionEventType,
  createMessageId,
  createSessionId,
} from "../deps.js";
import type { MessageInfo, MessagePart, MessageWithParts, SessionStorePort } from "../deps.js";
import { MessageHistoryImpl, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import {
  buildProviderRequestMessages,
  maybeLocalMicrocompactRuntimeEntries,
  restoreMicrocompactRuntimeEntries,
} from "../helpers/index.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { compactActiveConversation } from "./compact-active.js";
import { autoCompactIfNeeded, estimateCurrentModelInputTokens } from "./compact.js";
import { microcompactIfNeeded } from "./microcompact.js";
import type { AutoCompactLoopContext, TurnRequestState } from "./turn-loop-state.js";

test("C06 microcompact replays only its session's valid boundaries and is idempotent", () => {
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
  const event = {
    type: SessionEventType.MicrocompactBoundary,
    sessionId: "sess_fixture",
    payload: { ...live.payload, traceId: "trace", turnId: "turn" },
  } as SessionEvent;
  const restored = restoreMicrocompactRuntimeEntries({
    entries,
    sessionId: "sess_fixture",
    events: [event],
  });
  assert.deepEqual(restored, live.entries);
  assert.equal(
    restoreMicrocompactRuntimeEntries({
      entries: restored,
      sessionId: "sess_fixture",
      events: [event],
    }),
    restored,
  );
  assert.equal(
    restoreMicrocompactRuntimeEntries({ entries, sessionId: "sess_other", events: [event] }),
    entries,
  );
  assert.equal(
    restoreMicrocompactRuntimeEntries({
      entries,
      sessionId: "sess_fixture",
      events: [{ ...event, payload: {} } as SessionEvent],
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
    await runtime.closeBrowserSession();
  }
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

test("C06 persisted summary cold-restores the exact bounded live window and retains originals", async () => {
  const records = new Map<string, MessageWithParts>();
  const sessionId = createSessionId();
  const store = {
    getSession: async () => ({ id: sessionId }),
    messages: async () => [...records.values()],
    saveMessage: async (info: MessageInfo) => {
      records.set(info.id, {
        info: structuredClone(info),
        parts: records.get(info.id)?.parts ?? [],
      });
    },
    savePart: async (part: MessagePart) => {
      const message = records.get(part.messageID)!;
      message.parts = [
        ...message.parts.filter((previous) => previous.id !== part.id),
        structuredClone(part),
      ];
    },
    removeMessage: async ({ messageID }: { messageID: string }) => {
      records.delete(messageID);
    },
  } as unknown as SessionStorePort;
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    undefined,
    sessionId,
    { sessionStore: store },
  );
  runtime.persistCompactTimeline = async () => {};
  for (let i = 0; i < 7; i++) {
    for (const role of ["user", "assistant"] as const) {
      const id = createMessageId();
      const text = role === "user" ? `requirement ${i}` : `evidence-${i}:` + "x".repeat(100_000);
      records.set(id, {
        info: {
          id,
          role,
          sessionID: sessionId,
          time: { created: i * 2 + (role === "assistant" ? 1 : 0) },
        },
        parts: [{ id: `part-${id}`, type: "text", messageID: id, sessionID: sessionId, text }],
      } as unknown as MessageWithParts);
    }
  }
  await hydrateMessageHistoryFromSession({
    history: runtime.messageHistory,
    messages: [...records.values()],
  });
  runtime.latestConversationMessageId = [...records.values()].at(-1)!.info.id;
  const settingsBefore = JSON.stringify({
    properties: model.properties,
    options: model.options,
    config: runtime.config,
  });
  const result = await compactActiveConversation.call(
    runtime,
    undefined,
    runtime.rootTraceContext,
    [],
    { model, trigger: CompactTrigger.Auto },
  );
  assert.equal(result.outcome, "compacted");
  const restored = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({ history: restored, messages: [...records.values()] });
  const project = (entries: readonly RuntimeMessageEntry[]) =>
    buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
  assert.deepEqual(project(restored.borrowReadOnlyRuntimeEntries()), project(result.entries));
  assert.match(JSON.stringify(result.entries), /evidence-6/);
  assert.doesNotMatch(JSON.stringify(result.entries), /evidence-0/);
  assert.ok(
    [...records.values()].some((message) => JSON.stringify(message).includes("evidence-0")),
    "original archive is retained",
  );
  assert.equal(
    settingsBefore,
    JSON.stringify({
      properties: model.properties,
      options: model.options,
      config: runtime.config,
    }),
  );
  for (let round = 0; round < 3; round++) {
    for (const role of ["user", "assistant"] as const) {
      const id = createMessageId();
      records.set(id, {
        info: { id, role, sessionID: sessionId, time: { created: Date.now() } },
        parts: [
          {
            id: `part-${id}`,
            type: "text",
            messageID: id,
            sessionID: sessionId,
            text: `new-${round}-${role}`,
          },
        ],
      } as unknown as MessageWithParts);
    }
    runtime.messageHistory.init();
    await hydrateMessageHistoryFromSession({
      history: runtime.messageHistory,
      messages: [...records.values()],
    });
    runtime.latestConversationMessageId = [...records.values()].at(-1)!.info.id;
    await compactActiveConversation.call(runtime, undefined, runtime.rootTraceContext, [], {
      model,
      trigger: CompactTrigger.Auto,
    });
    restored.init();
    await hydrateMessageHistoryFromSession({ history: restored, messages: [...records.values()] });
    const cold = buildProviderRequestMessages({
      entries: restored.borrowReadOnlyRuntimeEntries(),
    }).messages;
    const live = buildProviderRequestMessages({
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    }).messages;
    const shape = (messages: typeof live) =>
      messages.map((m) => ({
        role: m.role,
        length: JSON.stringify(m).length,
        preview: typeof m.content === "string" ? m.content.slice(0, 48) : "blocks",
      }));
    assert.deepEqual(
      shape(cold),
      shape(live),
      `successive compact ${round} has the same live and cold-restored tail`,
    );
    assert.equal(JSON.stringify(cold) === JSON.stringify(live), true);
  }
  assert.ok(
    !JSON.stringify(restored.borrowReadOnlyRuntimeEntries()).includes("evidence-6:"),
    "older preserved rounds rotate out",
  );
  const turnRequestState = {
    entries: restored.borrowReadOnlyRuntimeEntries(),
    outputTokenContinuationCount: 0,
  } as TurnRequestState;
  let repeatedSummary = false;
  runtime.compactActiveConversation = async () => {
    repeatedSummary = true;
    throw new Error("Repeated compact");
  };
  const outcome = await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
    model,
    turnRequestState,
    rapidRefill: { shouldBlock: false },
    modelStepIndex: 0,
    phase: CompactPhase.PreRequest,
  } as AutoCompactLoopContext);
  assert.equal(outcome, "skipped");
  assert.equal(repeatedSummary, false);
});

test("C03 microcompact event persistence failure leaves canonical history untouched", async () => {
  const { runtime, model } = createMockRuntime(
    { compact: { microcompact: { thresholdTokens: 1 } } },
    undefined,
    createSessionId(),
    { sessionStore: {} as SessionStorePort },
  );
  for (let i = 0; i < 9; i++) {
    runtime.messageHistory.addAssistant("inspect", [{ id: `call-${i}`, name: "Bash", input: {} }]);
    runtime.messageHistory.addToolResult(`call-${i}`, "Bash", "output\n".repeat(1000), true);
  }
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  const before = JSON.stringify(entries);
  const state = { entries } as TurnRequestState;
  runtime.appendEvent = async () => {
    throw new Error("Synthetic persistence failure");
  };
  await assert.rejects(
    microcompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
      model,
      modelStepIndex: 1,
      phase: CompactPhase.MidTurn,
      turnRequestState: state,
    }),
    /persistence failure/,
  );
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
