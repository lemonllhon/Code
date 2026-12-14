import assert from "node:assert/strict";
import test from "node:test";
import { CompactTrigger, CoreErrorType, createCoreError, createSessionId } from "../deps.js";
import type { SessionStorePort } from "../deps.js";
import { MessageHistoryImpl } from "../../agent/message-history.js";
import {
  estimateRuntimeEntryTokens,
  selectCompactEntries,
  selectCompactEntriesAfterPromptTooLong,
} from "../helpers/index.js";
import {
  resolveCompactInputBudgetTokens,
  resolveCompactMaxPreservedTokens,
} from "../helpers/compact-selection-budget.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { compactActiveConversation } from "./compact-active.js";
import { scheduleBackgroundCompact } from "./compact-background.js";

test("C13 selectCompactEntries and reselect enforce maxPreservedTokens hard ceiling", () => {
  const history = new MessageHistoryImpl();
  history.addUser("initial requirement");
  for (let i = 0; i < 4; i += 1) {
    history.addAssistant(`round-${i}: ` + "x".repeat(40_000));
    history.addUser(`follow-up-${i}`);
  }
  const entries = history.borrowReadOnlyRuntimeEntries();
  // Each round is ~10,000 tokens; cap preserved tail at 15,000 tokens -> at most 1 group preserved
  const selected = selectCompactEntries({
    entries,
    maxPreservedTokens: 15_000,
    trigger: CompactTrigger.Auto,
  });
  assert.equal(selected.groupsPreserved, 1);
  assert.ok(estimateRuntimeEntryTokens(selected.preservedEntries) <= 15_000);

  // Prompt-too-long reselection must NOT break maxPreservedTokens by adding another 10k group
  const reselected = selectCompactEntriesAfterPromptTooLong({
    entries,
    currentGroupsPreserved: selected.groupsPreserved,
    maxPreservedTokens: 15_000,
    promptTooLongCause: new Error("prompt is too long: 50000 tokens > 30000 maximum"),
    trigger: CompactTrigger.Auto,
  });
  assert.equal(reselected, null);

  // If even the single latest group exceeds maxPreservedTokens, preserve 0 groups so everything compacts
  const zeroTail = selectCompactEntries({
    entries,
    maxPreservedTokens: 1_000,
    trigger: CompactTrigger.Auto,
  });
  assert.equal(zeroTail.groupsPreserved, 0);
  assert.equal(zeroTail.preservedEntries.length, 0);
});

test("C13 compactActiveConversation converges below inputBudgetTokens via aggressive fold and truncation fallback", async () => {
  let streamAttempts = 0;
  const seenRequestSizes: number[] = [];
  const { runtime, model } = createMockRuntime({ compact: { enabled: true } }, async function* () {
    streamAttempts += 1;
    if (streamAttempts === 1) {
      throw createCoreError(
        CoreErrorType.ModelContextExceeded,
        "Your input exceeds the context window of this model.",
      );
    }
    if (streamAttempts === 2) {
      throw createCoreError(
        CoreErrorType.ModelContextExceeded,
        "Your input exceeds the context window of this model.",
      );
    }
    yield { type: "text_start", id: "s" };
    yield { type: "text_delta", id: "s", text: "<summary>Compact converged cleanly</summary>" };
    yield { type: "text_end", id: "s" };
    yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1000, outputTokens: 20 } };
  });
  // Intercept request size via streamText wrapper
  const rawStream = model.streamText.bind(model);
  model.streamText = ((request: Parameters<typeof model.streamText>[0]) => {
    seenRequestSizes.push(JSON.stringify(request.messages).length);
    return rawStream(request);
  }) as typeof model.streamText;

  // Give model a 60k window (4096 output reserve -> 55,904 input budget, maxPreservedTokens = 30,747)
  Object.assign(model, {
    properties: { ...model.properties, contextWindow: 60_000 },
  });
  const inputBudget = resolveCompactInputBudgetTokens(model);
  const maxPreserved = resolveCompactMaxPreservedTokens(inputBudget);
  assert.equal(inputBudget, 55_904);
  assert.equal(maxPreserved, 30_747);

  // Add 4 huge rounds (~40k tokens each = ~160k tokens total, far above 56k input budget)
  runtime.messageHistory.addUser("huge task");
  for (let i = 0; i < 4; i += 1) {
    runtime.messageHistory.addAssistant(`step-${i}: ` + "A".repeat(160_000));
    runtime.messageHistory.addUser(`continue-${i}`);
  }

  const result = await compactActiveConversation.call(
    runtime,
    undefined,
    runtime.rootTraceContext,
    [],
    { model, trigger: CompactTrigger.Auto },
  );
  assert.equal(result.outcome, "compacted");
  assert.ok(
    streamAttempts === 3,
    `expected fold retry + truncation fallback, got ${streamAttempts}`,
  );
  assert.ok(
    seenRequestSizes[1]! < seenRequestSizes[0]!,
    "attempt 2 aggressive folding must shrink summary payload before dropping rounds",
  );
  assert.ok(
    seenRequestSizes[2]! < seenRequestSizes[1]!,
    "attempt 3 truncation fallback must drop oldest rounds when preserved tail cannot grow",
  );
  const postTokens = estimateRuntimeEntryTokens(result.entries);
  assert.ok(
    postTokens < inputBudget,
    `post-compact tokens (${postTokens}) must stay strictly below inputBudget (${inputBudget})`,
  );
});

test("C13 compact.background.unavailable logs structured failure reason on model context overflow", async () => {
  const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
  const sessionId = createSessionId();
  const store = {
    getSession: async () => ({ id: sessionId }),
    messages: async () =>
      Array.from({ length: 8 }, (_, idx) => ({
        info: {
          id: `m${idx + 1}`,
          role: idx % 2 === 0 ? "user" : "assistant",
          sessionID: sessionId,
          time: { created: idx + 1 },
        },
        parts: [
          {
            id: `p${idx + 1}`,
            type: "text",
            messageID: `m${idx + 1}`,
            sessionID: sessionId,
            text: "ok",
          },
        ],
      })),
  } as unknown as SessionStorePort;

  const mockLogger = {
    debug: () => {},
    info: () => {},
    warn: (message: string, context?: Record<string, unknown>) => {
      warnings.push({ message, context });
    },
    error: () => {},
    child: () => mockLogger,
  };
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          throw createCoreError(CoreErrorType.ModelContextExceeded, "context window exceeded");
        },
      }),
    }),
    sessionId,
    {
      sessionStore: store,
      logger: mockLogger,
    },
  );
  runtime.messageHistory.addUser("req");
  for (let i = 0; i < 4; i += 1) {
    runtime.messageHistory.addAssistant(`a-${i}`);
    runtime.messageHistory.addUser(`u-${i}`);
  }

  const work = scheduleBackgroundCompact(runtime, model, runtime.rootTraceContext, {
    reason: "mid_turn_soft_budget",
    midTurnDecision: { threshold: 100, tokenCount: 200 },
  });
  assert.ok(work);
  await work.catch(() => {});
  // Wait microtask for settled catch handler
  await new Promise((resolve) => setTimeout(resolve, 10));

  const unavailable = warnings.find((w) => w.context?.event === "compact.background.unavailable");
  assert.ok(unavailable, "expected compact.background.unavailable warn log");
  assert.equal(unavailable.context?.reason, "provider_context_exceeded");
});
