import assert from "node:assert/strict";
import test from "node:test";
import { CompactPhase, CompactTrigger, createMessageId, createSessionId } from "../deps.js";
import type { MessageInfo, MessagePart, MessageWithParts, SessionStorePort } from "../deps.js";
import { MessageHistoryImpl, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { buildProviderRequestMessages } from "../helpers/index.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { compactActiveConversation } from "./compact-active.js";
import { autoCompactIfNeeded, estimateCurrentModelInputTokens } from "./compact.js";
import type { AutoCompactLoopContext, TurnRequestState } from "./turn-loop-state.js";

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
  for (let retry = 0; retry < 3; retry++) {
    for (const role of ["user", "assistant"] as const) {
      const id = createMessageId();
      records.set(id, {
        info: {
          id,
          role,
          sessionID: sessionId,
          time: { created: Date.now() + retry },
          ...(role === "assistant"
            ? {
                tokens: {
                  input: 5000,
                  output: 10,
                  total: 5010,
                  reasoning: 0,
                  cache: { read: 0, write: 0 },
                },
              }
            : {}),
        },
        parts: [
          {
            id: `part-${id}`,
            type: "text",
            messageID: id,
            sessionID: sessionId,
            text: `short retry ${retry} ${role}`,
          },
        ],
      } as unknown as MessageWithParts);
    }
    runtime.messageHistory.init();
    await hydrateMessageHistoryFromSession({
      history: runtime.messageHistory,
      messages: [...records.values()],
    });
    turnRequestState.entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
    const projection = buildProviderRequestMessages({ entries: turnRequestState.entries });
    assert.ok(
      estimateCurrentModelInputTokens(projection.messages, projection.sourceEntries) < 10000,
    );
    assert.doesNotMatch(JSON.stringify(projection.messages), /evidence-0:|evidence-6:/);
    assert.equal(
      await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
        model,
        turnRequestState,
        rapidRefill: { shouldBlock: false },
        modelStepIndex: retry ? 1 : 0,
        phase: retry ? CompactPhase.MidTurn : CompactPhase.PreRequest,
      } as AutoCompactLoopContext),
      "skipped",
    );
  }
  assert.equal(
    repeatedSummary,
    false,
    "short cold-resumed retries never summarize the archived prefix again",
  );
});
