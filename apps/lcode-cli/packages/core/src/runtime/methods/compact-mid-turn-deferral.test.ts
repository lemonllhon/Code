import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  CompactPhase,
  CompactReason,
  createMessageId,
  createPartId,
  type SessionStorePort,
} from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { autoCompactIfNeeded } from "./compact.js";
import { activateBackgroundCompact } from "./compact-background.js";
import { resolveIdleCompactRetryDelayMs } from "./compact-background-idle.js";
import { compactTurnRequestBeforeModelStep } from "./turn-loop.js";
import type { AutoCompactLoopContext, RegularTurnLoopState } from "./turn-loop-state.js";

function createInMemoryStore(): SessionStorePort {
  const messages: Array<{
    id: string;
    role: string;
    sessionID: string;
    time: { created: number };
  }> = [];
  const parts: Array<{
    id: string;
    messageID: string;
    sessionID: string;
    type: string;
    text?: string;
  }> = [];
  const entries: Array<Record<string, unknown>> = [];
  return {
    messages: async () =>
      messages.map((info) => ({
        info,
        parts: parts.filter((p) => p.messageID === info.id),
      })) as never,
    parts: async ({ messageID }: { messageID: string }) =>
      parts.filter((p) => p.messageID === messageID) as never,
    saveMessage: async (msg: {
      id: string;
      role: string;
      sessionID: string;
      time: { created: number };
    }) => {
      const idx = messages.findIndex((m) => m.id === msg.id);
      if (idx >= 0) messages[idx] = msg;
      else messages.push(msg);
    },
    savePart: async (part: {
      id: string;
      messageID: string;
      sessionID: string;
      type: string;
      text?: string;
    }) => {
      parts.push(part);
    },
    saveParts: async ({
      parts: batch,
    }: {
      parts: Array<{
        id: string;
        messageID: string;
        sessionID: string;
        type: string;
        text?: string;
      }>;
    }) => {
      parts.push(...batch);
    },
    appendSessionEntry: async (entry: Record<string, unknown>) => {
      entries.push(entry);
    },
    sessionEntries: async () => entries as never,
    updateSession: async () => {},
    getSession: async () =>
      ({
        id: "sess_mid_turn",
        directory: process.cwd(),
        time: { created: 1, updated: 1 },
      }) as never,
  } as unknown as SessionStorePort;
}

async function seedLargeConversation(
  store: SessionStorePort,
  sessionId: string,
  rounds = 10,
  charsPerRound = 80_000,
) {
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    undefined,
    sessionId as never,
    { sessionStore: store },
  );
  Object.assign(model.properties, { contextWindow: 960_000 });
  runtime.workspaceRoot = process.cwd();
  runtime.persistCompactTimeline = async () => {};

  for (let i = 0; i < rounds; i++) {
    const userText = `step-user-${i}`;
    const assistantText = `step-assistant-${i}-` + "a".repeat(charsPerRound);
    runtime.messageHistory.addUser(userText);
    runtime.messageHistory.addAssistant(assistantText);
    const uid = createMessageId();
    const aid = createMessageId();
    await store.saveMessage({
      id: uid,
      role: "user",
      agent: "fixture",
      sessionID: sessionId as never,
      time: { created: 1000 + i * 2 },
    });
    await store.savePart({
      id: createPartId(),
      messageID: uid,
      sessionID: sessionId as never,
      type: "text",
      text: userText,
    });
    await store.saveMessage({
      id: aid,
      role: "assistant",
      agent: "fixture",
      sessionID: sessionId as never,
      time: { created: 1000 + i * 2 + 1 },
    });
    await store.savePart({
      id: createPartId(),
      messageID: aid,
      sessionID: sessionId as never,
      type: "text",
      text: assistantText,
    });
    runtime.latestConversationMessageId = aid;
  }
  return { runtime, model };
}

test("C11: MidTurn crossing soft working budget starts background candidate without blocking foreground, skips microcompact while pending, and activates on next step", async (t) => {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "lcode-midturn-bg-"));
  t.after(async () => {
    assert.ok(root.startsWith(base + sep));
    await rm(root, { recursive: true, force: true });
  });

  const store = createInMemoryStore();
  // 10 rounds * ~80k chars => ~200k estimated tokens (just above 192k soft budget, well below 268.8k soft sync ceiling and 926k capacity)
  const { runtime, model } = await seedLargeConversation(store, "sess_mid_turn", 10, 80_000);
  const startedSummary = Promise.withResolvers<void>();
  const releaseSummary = Promise.withResolvers<void>();
  t.after(async () => {
    startedSummary.resolve();
    releaseSummary.resolve();
    runtime.backgroundCompact?.dispose();
    await Promise.all(runtime.pendingSessionStoreDependentCloseWork);
  });

  let summaryCalls = 0;
  let syncCompactCalls = 0;
  runtime.compactActiveConversation = async () => {
    syncCompactCalls++;
    throw new Error("MidTurn soft budget must not block foreground with synchronous compact");
  };
  model.streamText = async function* (req) {
    summaryCalls++;
    startedSummary.resolve();
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(req?.abortSignal?.reason ?? new Error("aborted"));
      if (req?.abortSignal?.aborted) {
        onAbort();
        return;
      }
      req?.abortSignal?.addEventListener("abort", onAbort, { once: true });
      void releaseSummary.promise.then(() => {
        req?.abortSignal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    const summaryText = "<analysis>checked</analysis><summary>Condensed state of work.</summary>";
    yield { type: "text_start", id: "sum" };
    yield { type: "text_delta", id: "sum", text: summaryText };
    yield { type: "text_end", id: "sum" };
    yield {
      type: "finish",
      finishReason: "stop",
      usage: { inputTokens: 150000, outputTokens: 80 },
    };
  };

  const turnRequestState = {
    branchGeneration: runtime.branchGeneration,
    entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
    outputTokenContinuationCount: 0,
  };
  const context: AutoCompactLoopContext = {
    model,
    modelStepIndex: 8,
    phase: CompactPhase.MidTurn,
    compactReason: CompactReason.ContextLimit,
    rapidRefill: { shouldBlock: false, consecutiveRapidRefills: 0, toolTurnsSinceCompact: 3 },
    turnRequestState,
  };

  // Step 1: MidTurn crosses 192k soft budget -> starts background compact & returns skipped immediately (0 sync calls)
  const outcome1 = await autoCompactIfNeeded.call(
    runtime,
    runtime.rootTraceContext,
    [],
    undefined,
    context,
  );
  assert.equal(outcome1, "skipped");
  assert.equal(syncCompactCalls, 0);
  assert.equal(runtime.backgroundCompact?.state, "pending");

  // While background compact is pending, compactTurnRequestBeforeModelStep skips microcompact to protect prefix identity
  let microcompactCalled = 0;
  runtime.microcompactIfNeeded = async () => {
    microcompactCalled++;
    return "skipped" as never;
  };
  const loopState = {
    model,
    modelStepCount: 9,
    turnAbortSignal: new AbortController().signal,
    turnRequestState,
    turnTraceContext: runtime.rootTraceContext,
    events: [],
    historyRoundCount: 9,
    compactTracking: { consecutiveRapidRefills: 0, toolTurnsSinceCompact: 4 },
  } as unknown as RegularTurnLoopState;
  await startedSummary.promise;
  await compactTurnRequestBeforeModelStep(runtime, loopState);
  assert.equal(
    microcompactCalled,
    0,
    "microcompact must be skipped while background compact is pending",
  );
  assert.equal(summaryCalls, 1);

  // Foreground appends a new message while background summary finishes
  runtime.messageHistory.addUser("appended-while-preparing");
  turnRequestState.entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();

  releaseSummary.resolve();
  await Promise.all(runtime.pendingSessionStoreDependentCloseWork);
  assert.equal(runtime.backgroundCompact?.state, "ready");

  // Next safe boundary activates background candidate with zero additional summary call and preserves appended message
  const activated = await activateBackgroundCompact(runtime, context, runtime.rootTraceContext, []);
  assert.equal(activated, true);
  assert.equal(summaryCalls, 1);
  assert.ok(
    turnRequestState.entries.some((entry) =>
      JSON.stringify(entry).includes("appended-while-preparing"),
    ),
    "appended mid-turn entries must be preserved after activation",
  );
});

test("C11: MidTurn reaching soft sync ceiling or small hard-capacity window still runs synchronous compaction", async () => {
  const store = createInMemoryStore();
  // 16 rounds * ~80k chars => ~320k tokens (> 268.8k softSyncCeiling)
  const { runtime, model } = await seedLargeConversation(store, "sess_mid_sync", 16, 80_000);
  let syncCalls = 0;
  runtime.compactActiveConversation = async () => {
    syncCalls++;
    return {
      displayText: "Compacted",
      outcome: "compacted",
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries().slice(-2),
      tokenCount: 1000,
    };
  };
  const outcome = await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
    model,
    modelStepIndex: 8,
    phase: CompactPhase.MidTurn,
    compactReason: CompactReason.ContextLimit,
    rapidRefill: { shouldBlock: false, consecutiveRapidRefills: 0, toolTurnsSinceCompact: 4 },
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      outputTokenContinuationCount: 0,
    },
  });
  assert.equal(outcome, "compacted");
  assert.equal(syncCalls, 1);
});

test("C11: resolveIdleCompactRetryDelayMs respects retryAfterMs clamped to [5min, 60min]", () => {
  assert.equal(resolveIdleCompactRetryDelayMs(new Error("generic")), 5 * 60_000);
  assert.equal(resolveIdleCompactRetryDelayMs({ retryAfterMs: 30_000 }), 5 * 60_000);
  assert.equal(resolveIdleCompactRetryDelayMs({ retryAfterMs: 12 * 60_000 }), 12 * 60_000 + 5_000);
  assert.equal(
    resolveIdleCompactRetryDelayMs({ cause: { context: { retryAfterMs: 120 * 60_000 } } }),
    60 * 60_000,
  );
});
