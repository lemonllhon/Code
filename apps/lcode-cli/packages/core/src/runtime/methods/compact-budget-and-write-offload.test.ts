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
import { projectCompactSummaryTranscript } from "../helpers/compact-summary-transcript.js";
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

test("C14 compaction bounds reselect retries, jumps proportionally, and unstarves truncation on 40-round overflow without token gap", async () => {
  const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
  const infos: Array<{ message: string; context?: Record<string, unknown> }> = [];
  const mockLogger = {
    debug: () => {},
    info: (message: string, context?: Record<string, unknown>) => {
      infos.push({ message, context });
    },
    warn: (message: string, context?: Record<string, unknown>) => {
      warnings.push({ message, context });
    },
    error: () => {},
    child: () => mockLogger,
  };

  // 1. Unit check: proportional reselect jump when cause omits numeric token gap
  const bigHistory = new MessageHistoryImpl();
  bigHistory.addUser("initial requirement");
  for (let i = 0; i < 40; i += 1) {
    bigHistory.addAssistant(`round-${i}: ` + "a".repeat(2_000));
    bigHistory.addUser(`user-${i}`);
  }
  const bigEntries = bigHistory.borrowReadOnlyRuntimeEntries();
  const initialSel = selectCompactEntries({
    entries: bigEntries,
    maxPreservedTokens: 400_000,
    trigger: CompactTrigger.Auto,
  });
  const jumpedSel = selectCompactEntriesAfterPromptTooLong({
    entries: bigEntries,
    currentGroupsPreserved: initialSel.groupsPreserved,
    maxPreservedTokens: 400_000,
    promptTooLongCause: new Error("Model request exceeded the provider context window."),
    trigger: CompactTrigger.Auto,
  });
  assert.ok(jumpedSel, "expected proportional reselect jump");
  assert.ok(
    jumpedSel.groupsPreserved - initialSel.groupsPreserved >= 8,
    `expected proportional jump (>=8 groups) instead of +1 crawl, got +${jumpedSel.groupsPreserved - initialSel.groupsPreserved}`,
  );

  // 2. End-to-end bounded retry: provider keeps returning context_exceeded without token gap
  //    -> aggressive fold (1) + reselect (<=2) + truncate (<=3) -> succeeds on 2nd truncation or terminates <=7 calls!
  let modelCalls = 0;
  const { runtime, model } = createMockRuntime(
    { compact: { enabled: true } },
    async function* () {
      modelCalls += 1;
      if (modelCalls <= 5) {
        throw createCoreError(
          CoreErrorType.ModelContextExceeded,
          "Model request exceeded the provider context window.",
        );
      }
      yield { type: "text_start", id: "s" };
      yield {
        type: "text_delta",
        id: "s",
        text: "<summary>Bounded retry converged cleanly.</summary>",
      };
      yield { type: "text_end", id: "s" };
      yield {
        type: "finish",
        finishReason: "stop",
        usage: { inputTokens: 1000, outputTokens: 20 },
      };
    },
    createSessionId(),
    { logger: mockLogger },
  );

  runtime.messageHistory.addUser("initial requirement");
  for (let i = 0; i < 40; i += 1) {
    runtime.messageHistory.addAssistant(`round-${i}: ` + "b".repeat(1_600));
    runtime.messageHistory.addUser(`follow-up-${i}`);
  }

  const events: Parameters<typeof compactActiveConversation>[2] = [];
  const result = await compactActiveConversation.call(
    runtime,
    undefined,
    runtime.rootTraceContext,
    events,
    {
      model,
      trigger: CompactTrigger.Auto,
      singleAttempt: true,
    },
  );
  assert.equal(result.outcome, "compacted");
  assert.equal(modelCalls, 6, "expected 1 initial + 1 fold + 2 reselect + 2 truncate = 6 calls");
  assert.ok(
    infos.some((i) => i.context?.event === "compact.request.summary_transcript_fold.retry"),
    "expected aggressive folding retry before reselect",
  );
  const truncationRetries = warnings.filter(
    (w) => w.context?.event === "compact.prompt_too_long.retry",
  );
  assert.ok(
    truncationRetries.length >= 2,
    `expected unstarved truncation retries after bounded reselect, got ${truncationRetries.length}`,
  );

  // 3. Even if provider ALWAYS rejects with context_exceeded, attempts terminate strictly <= 7 (never 25!).
  let alwaysFailCalls = 0;
  const { runtime: rtFail, model: failModel } = createMockRuntime(
    { compact: { enabled: true } },
    () => {
      alwaysFailCalls += 1;
      return {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw createCoreError(
              CoreErrorType.ModelContextExceeded,
              "Model request exceeded the provider context window.",
            );
          },
        }),
      };
    },
    createSessionId(),
  );
  rtFail.messageHistory.addUser("initial requirement");
  for (let i = 0; i < 40; i += 1) {
    rtFail.messageHistory.addAssistant(`round-${i}: ` + "c".repeat(1_600));
    rtFail.messageHistory.addUser(`follow-up-${i}`);
  }
  await assert.rejects(
    () =>
      compactActiveConversation.call(rtFail, undefined, rtFail.rootTraceContext, [], {
        model: failModel,
        trigger: CompactTrigger.Auto,
        singleAttempt: true,
      }),
    /too long/i,
  );
  assert.ok(
    alwaysFailCalls <= 7,
    `expected strictly bounded prompt-too-long attempts (<=7), got ${alwaysFailCalls}`,
  );
});

test("C14 projectCompactSummaryTranscript enforces global char budget in aggressive mode while protecting prefix, recent messages, and prompt", () => {
  const messages = [
    { role: "system" as const, content: "SYSTEM_PREFIX_GUARD" },
    ...Array.from({ length: 200 }, (_, i) => ({
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `msg-${i}: ` + "中".repeat(5_000),
    })),
    { role: "user" as const, content: "FINAL_COMPACT_INSTRUCTION_EXACT" },
  ];
  const targetInputBudgetTokens = 100_000; // maxTotalChars = 150,000
  const projected = projectCompactSummaryTranscript(messages, {
    aggressive: true,
    targetInputBudgetTokens,
  });

  const totalChars = projected.reduce((acc, m) => {
    if (typeof m.content === "string") return acc + m.content.length;
    return acc + m.content.reduce((inner, b) => inner + (b.type === "text" ? b.text.length : 0), 0);
  }, 0);
  assert.ok(
    totalChars <= 150_000,
    `expected aggressive global budget to cap total chars <= 150,000, got ${totalChars}`,
  );
  const firstText =
    typeof projected[0]!.content === "string"
      ? projected[0]!.content
      : projected[0]!.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const lastText =
    typeof projected.at(-1)!.content === "string"
      ? projected.at(-1)!.content
      : projected
          .at(-1)!
          .content.map((b) => (b.type === "text" ? b.text : ""))
          .join("");
  assert.equal(firstText, "SYSTEM_PREFIX_GUARD");
  assert.equal(lastText, "FINAL_COMPACT_INSTRUCTION_EXACT");
  // Recent 4 messages before final instruction remain intact when budget accommodates them
  const recentMsg = projected[projected.length - 2]!;
  const recentText =
    typeof recentMsg.content === "string"
      ? recentMsg.content
      : recentMsg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  assert.equal(recentText, `msg-199: ` + "中".repeat(5_000));
});
