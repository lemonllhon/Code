import assert from "node:assert/strict";
import test from "node:test";
import type { MessageId, Model, SessionStorePort, TurnId } from "@lcode/contracts";
import { CoreErrorType, TurnMachineImpl } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  createRuntimeUserEntry,
  MessageHistoryImpl,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  classifyIncompleteEmptyContinuation,
  filterOutputTokenContinuationEntries,
  isIncompleteEmptyFinishReason,
  isTurnContinuationRecoveryActive,
  MAX_INCOMPLETE_EMPTY_CONTINUATIONS,
} from "./turn-output-token-continuation.js";
import { commitModelStepResult } from "./turn-model-step-result.js";

function createTestHarness(initialEntries?: RuntimeMessageEntry[]) {
  const history = new MessageHistoryImpl();
  const entries = initialEntries ?? [createRuntimeUserEntry("analyze session")];
  history.init(entries);

  const removedMessages: string[] = [];
  const savedParts: unknown[] = [];
  const persistedAssistants: Array<{
    messageId: string;
    patch?: Record<string, unknown>;
  }> = [];
  const persistedParts: unknown[] = [];
  const warnLogs: Array<{ message: string; payload?: Record<string, unknown> }> = [];
  const events: unknown[] = [];

  const runtime = {
    branchGeneration: 1,
    sessionId: "sess_test",
    config: {},
    messageHistory: history,
    latestAssistantMessageId: "msg_prev_assistant" as MessageId,
    latestAssistantTurnId: "turn_prev" as TurnId,
    latestConversationMessageId: "msg_prev_conv" as MessageId,
    currentTurnFileChanges: [],
    mainTurnCacheHitAggregate: {
      requestCount: 0,
      totalInputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheWriteTokens: 0,
    },
    sessionStore: {
      saveParts: async (batch: unknown) => {
        savedParts.push(batch);
      },
      removeMessage: async (args: { messageID: string }) => {
        removedMessages.push(args.messageID);
      },
    } as unknown as SessionStorePort,
    extractToolCallsFromResult: () => [],
    createEvent: (type: unknown, payload: unknown) => ({ type, payload }),
    appendEvent: async (event: unknown) => {
      events.push(event);
    },
    persistPart: async (part: unknown) => {
      persistedParts.push(part);
    },
    persistAssistantMessage: async (
      messageId: string,
      _userMessageId: string,
      _createdAt: number,
      patch?: Record<string, unknown>,
    ) => {
      persistedAssistants.push({ messageId, ...(patch ? { patch } : {}) });
    },
    runStopHooks: async () => ({ shouldContinue: false, additionalContexts: [] }),
    shouldContinueAfterStopHooks: () => false,
    hasInlineGuidePendingInput: () => false,
    runtimeTaskRegistry: { all: () => ({}) },
    fallbackPendingGuidesToQueue: async () => {},
    drainPendingRuntimeCommandsForActiveLoop: async () => ({
      drained: 0,
      runtimeEntries: [],
      backgroundSubagentResultConsumed: false,
      workflowResultConsumed: false,
    }),
    logger: {
      debug: () => {},
      info: () => {},
      warn: (message: string, payload?: Record<string, unknown>) => {
        warnLogs.push({ message, payload });
      },
      error: () => {},
    },
  } as unknown as AgentRuntimeInternal;

  const model = {
    providerId: "fixture-provider",
    modelId: "fixture-model",
    options: {},
    properties: { supportsToolCall: true },
  } as unknown as Model;

  const state = {
    activeTurn: { steerable: true },
    currentUserMessageId: "msg_user_1" as MessageId,
    events: [],
    historyRoundCount: 0,
    input: "分析这个会话",
    model,
    modelResponse: "",
    modelStepCount: 0,
    reactiveCompactAttemptedInCurrentModelStep: true,
    stopHookContinuationCount: 0,
    tokenCount: 0,
    toolCallCount: 0,
    turnAbortSignal: new AbortController().signal,
    turnMachine: new TurnMachineImpl(
      new TurnMachineImpl(
        TurnMachineImpl.create(
          "sess_test" as never,
          1,
          "分析这个会话",
          "fixture-provider" as never,
          "fixture-model" as never,
        ).start(),
      ).startModelRequest("fixture-provider/fixture-model", []),
    ),
    turnRequestState: {
      branchGeneration: 1,
      entries: [...entries],
      outputTokenContinuationCount: 0,
    },
    turnTraceContext: {},
    userMessageId: "msg_user_1" as MessageId,
  } as unknown as RegularTurnLoopState;

  const createExecution = (assistantMessageId: string) => ({
    assistantCreatedAt: 1000,
    assistantMessageId: assistantMessageId as MessageId,
    assistantPersistenceAnchor: {
      latestAssistantMessageId: "msg_prev_assistant" as MessageId,
      latestAssistantTurnId: "turn_prev" as TurnId,
      latestConversationMessageId: "msg_prev_conv" as MessageId,
    },
    executionModelSelection: {
      providerId: model.providerId,
      modelId: model.modelId,
    },
    model,
    modelStartedAt: 1000,
    modelStepIndex: state.modelStepCount,
    modelTraceContext: {},
    networkEventStartIndex: 0,
    querySource: "main_turn" as const,
    streamingToolCoordinator: {
      drain: async () => new Map(),
    },
  });

  return {
    createExecution,
    events,
    history,
    persistedAssistants,
    persistedParts,
    removedMessages,
    runtime,
    savedParts,
    state,
    warnLogs,
  };
}

test("classifyIncompleteEmptyContinuation matches only abnormal empty finishes within budget", () => {
  for (const finishReason of ["other", "unknown", "error", undefined, ""]) {
    assert.equal(isIncompleteEmptyFinishReason(finishReason, undefined), true);
    assert.equal(
      classifyIncompleteEmptyContinuation({
        continuationCount: 0,
        finishReason,
        rawFinishReason: undefined,
        responseLength: 0,
        toolCallCount: 0,
      }),
      "continue",
    );
    assert.equal(
      classifyIncompleteEmptyContinuation({
        continuationCount: MAX_INCOMPLETE_EMPTY_CONTINUATIONS,
        finishReason,
        rawFinishReason: undefined,
        responseLength: 0,
        toolCallCount: 0,
      }),
      "exhausted",
    );
  }

  for (const finishReason of ["stop", "end_turn", "tool-calls", "content-filter", "length"]) {
    assert.equal(isIncompleteEmptyFinishReason(finishReason, undefined), false);
    assert.equal(
      classifyIncompleteEmptyContinuation({
        continuationCount: 0,
        finishReason,
        rawFinishReason: undefined,
        responseLength: 0,
        toolCallCount: 0,
      }),
      "none",
    );
  }

  for (const rawFinishReason of [
    "stop",
    "end_turn",
    "content_filter",
    "refusal",
    "pause_turn",
    "max_tokens",
  ]) {
    assert.equal(isIncompleteEmptyFinishReason("other", rawFinishReason), false);
  }

  assert.equal(
    classifyIncompleteEmptyContinuation({
      continuationCount: 0,
      finishReason: "other",
      rawFinishReason: undefined,
      responseLength: 1,
      toolCallCount: 0,
    }),
    "none",
  );
  assert.equal(
    classifyIncompleteEmptyContinuation({
      continuationCount: 0,
      finishReason: "other",
      rawFinishReason: undefined,
      responseLength: 0,
      toolCallCount: 1,
    }),
    "none",
  );
});

test("E07: reasoning-only finishReason=other auto-continues cleanly and resets on real reply", async () => {
  const harness = createTestHarness();
  harness.state.continuedAnswerParts = ["前半段正文"];

  const step1 = await commitModelStepResult.call(
    harness.runtime,
    harness.state,
    { archiveReadAvailable: true, requestEntries: harness.state.turnRequestState.entries } as never,
    harness.createExecution("msg_asst_1") as never,
    {
      finishReason: "other",
      reasoning: [{ type: "reasoning", text: "我先整理一下前面排查的结论..." }],
      text: "",
      toolCalls: [],
      usage: {
        inputTokens: 154359,
        outputTokens: 58,
        reasoningTokens: 53,
        totalTokens: 154417,
      },
    } as never,
  );

  assert.equal(step1, "output_continuation");
  assert.equal(harness.state.turnRequestState.incompleteEmptyContinuationCount, 1);
  assert.equal(isTurnContinuationRecoveryActive(harness.state.turnRequestState), true);
  assert.equal(harness.state.reactiveCompactAttemptedInCurrentModelStep, false);
  assert.equal(harness.state.historyRoundCount, 1);
  assert.deepEqual(harness.state.continuedAnswerParts, ["前半段正文"]);
  assert.equal(harness.removedMessages.length, 0);
  assert.equal(
    harness.warnLogs.some((entry) => entry.payload?.event === "model.response.incomplete_empty"),
    true,
  );
  // 续跑条目仅留在 turnRequestState，不写入 canonical MessageHistory
  assert.equal(harness.state.turnRequestState.entries.length, 3);
  assert.equal(harness.history.borrowReadOnlyRuntimeEntries().length, 2);
  assert.equal(
    filterOutputTokenContinuationEntries(harness.state.turnRequestState.entries).length,
    2,
  );

  harness.state.turnMachine = new TurnMachineImpl(
    harness.state.turnMachine.startModelRequest("fixture-provider/fixture-model", []),
  );
  const step2 = await commitModelStepResult.call(
    harness.runtime,
    harness.state,
    { archiveReadAvailable: true, requestEntries: harness.state.turnRequestState.entries } as never,
    harness.createExecution("msg_asst_2") as never,
    {
      finishReason: "stop",
      text: "后半段最终回复",
      toolCalls: [],
      usage: { inputTokens: 154400, outputTokens: 120, totalTokens: 154520 },
    } as never,
  );

  assert.equal(step2, "break");
  assert.equal(harness.state.turnRequestState.incompleteEmptyContinuationCount, 0);
  assert.equal(isTurnContinuationRecoveryActive(harness.state.turnRequestState), false);
  assert.equal(harness.state.modelResponse, "前半段正文后半段最终回复");
});

test("E07: non-zero-usage empty finishReason=other without reasoning removes empty placeholder and continues", async () => {
  const harness = createTestHarness();
  harness.runtime.latestConversationMessageId = "msg_asst_empty" as MessageId;
  harness.runtime.latestAssistantMessageId = "msg_asst_empty" as MessageId;

  const step = await commitModelStepResult.call(
    harness.runtime,
    harness.state,
    { archiveReadAvailable: true, requestEntries: harness.state.turnRequestState.entries } as never,
    harness.createExecution("msg_asst_empty") as never,
    {
      finishReason: "other",
      reasoning: [],
      text: "",
      toolCalls: [],
      usage: { inputTokens: 1200, outputTokens: 0, totalTokens: 1200 },
    } as never,
  );

  assert.equal(step, "output_continuation");
  assert.deepEqual(harness.removedMessages, ["msg_asst_empty"]);
  assert.equal(harness.runtime.latestConversationMessageId, "msg_prev_conv");
  assert.equal(harness.runtime.latestAssistantMessageId, "msg_prev_assistant");
  assert.equal(harness.state.turnRequestState.incompleteEmptyContinuationCount, 1);
  assert.equal(harness.history.borrowReadOnlyRuntimeEntries().length, 1);
});

test("E07: repeated abnormal empty finishes exhaust after max continuations and throw retryable ModelError", async () => {
  const harness = createTestHarness();
  harness.state.turnRequestState.incompleteEmptyContinuationCount =
    MAX_INCOMPLETE_EMPTY_CONTINUATIONS;

  await assert.rejects(
    async () => {
      await commitModelStepResult.call(
        harness.runtime,
        harness.state,
        {
          archiveReadAvailable: true,
          requestEntries: harness.state.turnRequestState.entries,
        } as never,
        harness.createExecution("msg_asst_exhausted") as never,
        {
          finishReason: "other",
          reasoning: [{ type: "reasoning", text: "truncated thought" }],
          text: "",
          toolCalls: [],
          usage: { inputTokens: 2000, outputTokens: 12, reasoningTokens: 12, totalTokens: 2012 },
        } as never,
      );
    },
    (error: unknown) => {
      const coreError = error as {
        type?: string;
        recoverable?: boolean;
        context?: Record<string, unknown>;
      };
      assert.equal(coreError.type, CoreErrorType.ModelError);
      assert.equal(coreError.recoverable, true);
      assert.equal(coreError.context?.reason, "incomplete_empty_model_response");
      assert.equal(coreError.context?.providerCode, "incomplete_empty_model_response");
      assert.equal(coreError.context?.source, "provider");
      assert.equal(coreError.context?.finishReason, "other");
      return true;
    },
  );

  assert.equal(harness.state.turnRequestState.incompleteEmptyContinuationCount, 0);
  assert.equal(harness.state.activeTurn?.steerable, false);
  const errorCarrier = harness.persistedAssistants.find(
    (item) => item.patch && "error" in item.patch,
  );
  assert.ok(errorCarrier, "should persist retryable error carrier for cold hydration");
  const persistedData = (errorCarrier!.patch!.error as { data?: Record<string, unknown> }).data;
  assert.equal(persistedData?.retryable, true);
  assert.equal(
    (persistedData?.attribution as { reason?: string } | undefined)?.reason,
    "incomplete_empty_model_response",
  );
});

test("E07: stop, content_filter raw reason, and automationCreateLimitReached do not trigger incomplete-empty continuation", async () => {
  // 1. finishReason=stop with reasoning-only
  const stopHarness = createTestHarness();
  const stopResult = await commitModelStepResult.call(
    stopHarness.runtime,
    stopHarness.state,
    {
      archiveReadAvailable: true,
      requestEntries: stopHarness.state.turnRequestState.entries,
    } as never,
    stopHarness.createExecution("msg_stop") as never,
    {
      finishReason: "stop",
      reasoning: [{ type: "reasoning", text: "done" }],
      text: "",
      toolCalls: [],
      usage: { inputTokens: 500, outputTokens: 5, reasoningTokens: 5, totalTokens: 505 },
    } as never,
  );
  assert.equal(stopResult, "break");
  assert.equal(stopHarness.state.turnRequestState.incompleteEmptyContinuationCount ?? 0, 0);

  // 2. finishReason=other with rawFinishReason=content_filter
  const filterHarness = createTestHarness();
  const filterResult = await commitModelStepResult.call(
    filterHarness.runtime,
    filterHarness.state,
    {
      archiveReadAvailable: true,
      requestEntries: filterHarness.state.turnRequestState.entries,
    } as never,
    filterHarness.createExecution("msg_filter") as never,
    {
      finishReason: "other",
      providerMetadata: { rawFinishReason: "content_filter" },
      reasoning: [{ type: "reasoning", text: "blocked" }],
      text: "",
      toolCalls: [],
      usage: { inputTokens: 500, outputTokens: 5, reasoningTokens: 5, totalTokens: 505 },
    } as never,
  );
  assert.equal(filterResult, "break");
  assert.equal(filterHarness.state.turnRequestState.incompleteEmptyContinuationCount ?? 0, 0);

  // 3. automationCreateLimitReached local terminal response
  const automationHarness = createTestHarness();
  automationHarness.state.automationCreateLimitReached = true;
  const automationResult = await commitModelStepResult.call(
    automationHarness.runtime,
    automationHarness.state,
    {
      archiveReadAvailable: true,
      requestEntries: automationHarness.state.turnRequestState.entries,
    } as never,
    automationHarness.createExecution("msg_auto") as never,
    {
      finishReason: "other",
      reasoning: [],
      text: "",
      toolCalls: [],
      usage: { inputTokens: 500, outputTokens: 1, totalTokens: 501 },
    } as never,
  );
  assert.equal(automationResult, "break");
  assert.match(automationHarness.state.modelResponse, /20/);
  assert.equal(automationHarness.state.turnRequestState.incompleteEmptyContinuationCount ?? 0, 0);
});
