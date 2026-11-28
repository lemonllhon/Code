import assert from "node:assert/strict";
import test from "node:test";
import {
  createMessageId,
  createSessionId,
  CompactTrigger,
  CompactPhase,
  SessionEventType,
  getCurrentModelInvocationContext,
  type MessageInfo,
  type MessagePart,
  type MessageWithParts,
  type SessionStorePort,
  type NativeCompactionWindow,
} from "@lcode/contracts";
import { createRuntimeAssistantEntry, MessageHistoryImpl } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { compactActiveConversation } from "./compact-active.js";
import {
  ensureNativeContextCompatible,
  nativeContextFromEntries,
  nativeModelScope,
} from "./compact-native-context.js";
import { activateBackgroundCompact, scheduleBackgroundCompact } from "./compact-background.js";
import { buildProviderRequestMessages } from "../helpers/provider-request-messages.js";
import { projectSessionHistorySearchText } from "../../session-context/session-history-search.js";
import type { AutoCompactLoopContext } from "./turn-loop-state.js";
import { appendOutputTokenContinuation } from "./turn-output-token-continuation.js";

async function fixture() {
  const usageFacts: Array<{ inputTokens?: number; outputTokens?: number; status?: string }> = [];
  const records = new Map<string, MessageWithParts>();
  const sessionId = createSessionId();
  const store = {
    recordModelUsage: async (fact: {
      inputTokens?: number;
      outputTokens?: number;
      status?: string;
    }) => {
      usageFacts.push(fact);
    },
    upsertTurnUsage: async () => {},
    upsertToolUsage: async () => {},
    pruneUsage: async () => {},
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
      message.parts = [...message.parts.filter((old) => old.id !== part.id), structuredClone(part)];
    },
    removeMessage: async ({ messageID }: { messageID: string }) => {
      records.delete(messageID);
    },
  } as unknown as SessionStorePort;
  const { runtime, model, storedEvents } = createMockRuntime(
    { compact: { enabled: true, workingContextTokens: 192_000 } },
    undefined,
    sessionId,
    { sessionStore: store },
  );
  Object.assign(model, { properties: { ...model.properties, contextWindow: 1_000_000 } });
  runtime.persistCompactTimeline = async () => {};
  function add(role: "user" | "assistant", text: string) {
    const id = createMessageId();
    records.set(id, {
      info: { id, role, sessionID: sessionId, time: { created: records.size } },
      parts: [{ id: `p-${id}`, type: "text", messageID: id, sessionID: sessionId, text }],
    } as unknown as MessageWithParts);
    return id;
  }
  for (let i = 0; i < 7; i++) {
    add("user", `requirement-${i}`);
    add("assistant", `evidence-${i}:` + "x".repeat(100_000));
  }
  await hydrateMessageHistoryFromSession({
    history: runtime.messageHistory,
    messages: [...records.values()],
  });
  runtime.latestConversationMessageId = [...records.values()].at(-1)!.info.id;
  return { runtime, model, records, storedEvents, add, usageFacts };
}

test("native compaction keeps actual tools in the request and only metadata in invocation context", async () => {
  const { runtime, model } = await fixture();
  Object.assign(model, {
    nativeCompactionCapability: {
      status: "supported",
      protocol: "anthropic-messages",
      scopeKey: "a".repeat(64),
    },
    compact: async (request: import("@lcode/contracts").NativeCompactionRequest) => {
      assert.deepEqual(
        request.tools?.map((tool) => tool.name),
        ["Read"],
      );
      assert.equal(request.tools?.[0]?.execute, undefined);
      const invocation = getCurrentModelInvocationContext() as Record<string, unknown>;
      assert.equal(invocation.messages, undefined);
      assert.equal(invocation.tools, undefined);
      return {
        status: "compacted",
        usage: { inputTokens: 100, outputTokens: 10 },
        summary: "portable summary",
        window: {
          protocol: "anthropic-messages",
          version: 1,
          scopeKey: "a".repeat(64),
          modelId: model.modelId,
          requestShapeHash: "b".repeat(64),
          payload: JSON.stringify([
            { type: "compaction", content: "portable summary", signature: "fixture-signature" },
          ]),
        },
      };
    },
  });
  runtime.latestMainRequestTools = {
    modelKey: nativeModelScope(model),
    tools: [
      {
        name: "Read",
        inputSchema: { type: "object" },
        execute: () => {
          throw Error("must not execute");
        },
      },
    ],
  };
  const result = await compactActiveConversation.call(
    runtime,
    undefined,
    runtime.rootTraceContext,
    [],
    { model, trigger: CompactTrigger.Auto },
  );
  assert.equal(result.outcome, "compacted");
});

test("incomplete paid native compaction records provider usage once and never replaces accepted history", async () => {
  const { runtime, model, usageFacts, storedEvents } = await fixture();
  const before = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  let calls = 0;
  Object.assign(model, {
    nativeCompactionCapability: { status: "supported", scopeKey: "a".repeat(64) },
    compact: async () => {
      calls++;
      return { status: "incomplete", usage: { inputTokens: 100, outputTokens: 10 } };
    },
  });
  await assert.rejects(
    compactActiveConversation.call(runtime, undefined, runtime.rootTraceContext, [], {
      model,
      trigger: CompactTrigger.Auto,
    }),
    /no complete window/,
  );
  assert.equal(calls, 1);
  assert.equal(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), before);
  assert.equal(usageFacts.length, 1);
  assert.equal(usageFacts[0]?.inputTokens, 100);
  assert.equal(usageFacts[0]?.outputTokens, 10);
  assert.equal(
    storedEvents.some((event) => event.type === SessionEventType.CompactBoundary),
    false,
  );
});

test("native compact window survives existing persistence/hydration; incompatible model restores originals", async () => {
  const { runtime, model, records, storedEvents } = await fixture();
  const window: NativeCompactionWindow = {
    protocol: "openai-responses",
    version: 1,
    scopeKey: "a".repeat(64),
    modelId: model.modelId,
    requestShapeHash: "b".repeat(64),
    payload: JSON.stringify([
      { type: "message", role: "user", content: "retained" },
      { type: "compaction", encrypted_content: "opaque" },
    ]),
  };
  let calls = 0;
  Object.assign(model, {
    nativeCompactionCapability: { status: "supported", scopeKey: window.scopeKey },
    compact: async () => {
      calls++;
      return { status: "compacted", window, usage: { inputTokens: 100, outputTokens: 10 } };
    },
  });
  const result = await compactActiveConversation.call(
    runtime,
    undefined,
    runtime.rootTraceContext,
    [],
    { model, trigger: CompactTrigger.Auto },
  );
  assert.equal(calls, 1);
  assert.equal(result.outcome, "compacted");
  const boundary = storedEvents.find((event) => event.type === SessionEventType.CompactBoundary);
  assert.ok(boundary);
  assert.equal((boundary.payload as { nativeWindow?: unknown }).nativeWindow, undefined);
  const cold = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({ history: cold, messages: [...records.values()] });
  assert.deepEqual(nativeContextFromEntries(cold.borrowReadOnlyRuntimeEntries())?.window, window);
  assert.deepEqual(nativeContextFromEntries(result.entries)?.window, window);
  const historySearch = projectSessionHistorySearchText({
    messages: [...records.values()],
    session: { id: runtime.sessionId } as never,
    query: "evidence-0",
  });
  assert.match(historySearch.searchText, /evidence-0/);
  assert.doesNotMatch(historySearch.searchText, /opaque/);
  assert.ok(
    buildProviderRequestMessages({ entries: result.entries }).messages.some(
      (message) => message.opaqueContextTokens! > 0,
    ),
  );
  assert.equal(
    await ensureNativeContextCompatible(runtime, model, runtime.rootTraceContext, result.entries),
    undefined,
  );
  Object.assign(model, {
    nativeCompactionCapability: { status: "supported", scopeKey: "c".repeat(64) },
  });
  const completed = {
    entries: result.entries,
    branchGeneration: runtime.branchGeneration,
    outputTokenContinuationCount: 0,
  };
  appendOutputTokenContinuation(completed);
  completed.entries = [
    ...completed.entries,
    createRuntimeAssistantEntry("Continuation completed."),
  ];
  const portable = await ensureNativeContextCompatible(
    runtime,
    model,
    runtime.rootTraceContext,
    completed.entries,
  );
  assert.equal(nativeContextFromEntries(portable!), undefined);
  assert.match(JSON.stringify(portable), /evidence-0/);
  assert.doesNotMatch(JSON.stringify(portable), /Resume directly/u);
  assert.equal(runtime.nativeCompactFallbackRequired, true);
});

test("completed background candidate activates without a second model call, preserves appended input and cold window", async () => {
  const { runtime, model, records, storedEvents, add } = await fixture();
  const before = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  scheduleBackgroundCompact(runtime, model, runtime.rootTraceContext);
  await Promise.all(runtime.pendingSessionStoreDependentCloseWork);
  assert.ok(runtime.backgroundCompact);
  assert.equal(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), before);
  const requestCount = storedEvents.filter(
    (event) => event.type === SessionEventType.ModelRequest,
  ).length;
  assert.ok(requestCount > 0);
  add("user", "new appended requirement");
  runtime.messageHistory.addUser("new appended requirement");
  const state = {
    entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    outputTokenContinuationCount: 0,
  };
  const context = {
    model,
    turnRequestState: state,
    phase: CompactPhase.PreRequest,
    modelStepIndex: 0,
    rapidRefill: { shouldBlock: false },
  } as AutoCompactLoopContext;
  assert.equal(
    await activateBackgroundCompact(runtime, context, runtime.rootTraceContext, []),
    true,
  );
  assert.equal(
    storedEvents.filter((event) => event.type === SessionEventType.ModelRequest).length,
    requestCount,
  );
  assert.match(JSON.stringify(state.entries), /new appended requirement/);
  const cold = new MessageHistoryImpl();
  await hydrateMessageHistoryFromSession({ history: cold, messages: [...records.values()] });
  const project = (entries: typeof state.entries) =>
    buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
  assert.deepEqual(project(cold.borrowReadOnlyRuntimeEntries()), project(state.entries));
  assert.doesNotMatch(JSON.stringify(state.entries), /evidence-0/);
  assert.match(JSON.stringify([...records.values()]), /evidence-0/);
});
