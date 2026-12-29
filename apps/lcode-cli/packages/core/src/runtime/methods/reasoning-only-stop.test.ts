import assert from "node:assert/strict";
import test from "node:test";
import type { TurnRequestState } from "./turn-loop-state.js";
import {
  appendIncompleteEmptyContinuation,
  classifyIncompleteEmptyContinuation,
  completeOutputTokenRecovery,
  createContinuationExhaustedError,
  filterOutputTokenContinuationEntries,
} from "./turn-output-token-continuation.js";

const stopped = {
  finishReason: "stop",
  rawFinishReason: "stop",
  responseLength: 0,
  toolCallCount: 0,
  reasoningOnlyStop: true as const,
  continuationCount: 0,
};

test("only an explicitly handed-off reasoning stop can start a continuation", () => {
  assert.equal(classifyIncompleteEmptyContinuation(stopped), "continue");
  assert.equal(
    classifyIncompleteEmptyContinuation({
      ...stopped,
      finishReason: "end_turn",
      rawFinishReason: " END_TURN ",
    }),
    "continue",
  );
  for (const override of [
    { reasoningOnlyStop: undefined },
    { responseLength: 1 },
    { toolCallCount: 1 },
    { finishReason: "content-filter" },
    { rawFinishReason: "refusal" },
    { rawFinishReason: "max_tokens" },
    { rawFinishReason: "safety" },
  ]) {
    assert.equal(classifyIncompleteEmptyContinuation({ ...stopped, ...override }), "none");
  }
  assert.equal(
    classifyIncompleteEmptyContinuation({ ...stopped, continuationCount: 1 }),
    "exhausted",
  );
});

test("changing the finish reason cannot multiply a reasoning-only continuation", () => {
  const state: TurnRequestState = {
    branchGeneration: 0,
    entries: [],
    outputTokenContinuationCount: 0,
  };
  appendIncompleteEmptyContinuation(state, true);
  assert.equal(state.incompleteEmptyContinuationCount, 1);
  assert.equal(state.reasoningOnlyContinuationUsed, true);
  assert.match(JSON.stringify(state.entries), /do not repeat/i);
  assert.deepEqual(filterOutputTokenContinuationEntries(state.entries), []);
  for (const finishReason of ["stop", "unknown", "other"]) {
    assert.equal(
      classifyIncompleteEmptyContinuation({
        ...stopped,
        reasoningOnlyStop: undefined,
        reasoningOnlyContinuationUsed: state.reasoningOnlyContinuationUsed,
        finishReason,
        rawFinishReason: finishReason,
        continuationCount: state.incompleteEmptyContinuationCount,
      }),
      "exhausted",
    );
  }
  completeOutputTokenRecovery(state);
  assert.ok(!state.reasoningOnlyContinuationUsed);
  assert.equal(state.incompleteEmptyContinuationCount, 0);
});

test("a repeated empty reply preserves the reason for both live and restored errors", () => {
  const { error, persistedError } = createContinuationExhaustedError({
    kind: "incomplete_empty",
    finishReason: "stop",
    reasoningOnlyContinuationUsed: true,
  });
  assert.equal(error.context?.reason, "empty_model_response");
  assert.equal(error.context?.providerCode, "reasoning_only_response");
  assert.match(JSON.stringify(persistedError.data.attribution), /reasoning_only_response/);
  assert.doesNotMatch(error.message, /no usage|invalid request/i);
});
