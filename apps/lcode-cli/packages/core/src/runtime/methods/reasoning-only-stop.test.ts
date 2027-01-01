import assert from "node:assert/strict";
import test from "node:test";
import type { TurnRequestState } from "./turn-loop-state.js";
import {
  appendIncompleteEmptyContinuation,
  classifyIncompleteEmptyContinuation,
  completeOutputTokenRecovery,
  createContinuationExhaustedError,
  emptyStopKindForStep,
  filterOutputTokenContinuationEntries,
} from "./turn-output-token-continuation.js";

const stopped = {
  finishReason: "stop",
  rawFinishReason: "stop",
  responseLength: 0,
  toolCallCount: 0,
  stopKind: "reasoning" as const,
  continuationCount: 0,
};

test("only an explicitly handed-off empty stop can start a continuation", () => {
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
    { stopKind: undefined },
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
  appendIncompleteEmptyContinuation(state, "reasoning");
  assert.equal(state.incompleteEmptyContinuationCount, 1);
  assert.equal(state.emptyStopContinuation, "reasoning");
  assert.match(JSON.stringify(state.entries), /do not repeat/i);
  assert.deepEqual(filterOutputTokenContinuationEntries(state.entries), []);
  for (const finishReason of ["stop", "unknown", "other"]) {
    assert.equal(
      classifyIncompleteEmptyContinuation({
        ...stopped,
        stopKind: state.emptyStopContinuation,
        finishReason,
        rawFinishReason: finishReason,
        continuationCount: state.incompleteEmptyContinuationCount,
      }),
      "exhausted",
    );
  }
  completeOutputTokenRecovery(state);
  assert.ok(!state.emptyStopContinuation);
  assert.equal(state.incompleteEmptyContinuationCount, 0);
});

test("a repeated empty reply preserves the reason for both live and restored errors", () => {
  const { error, persistedError } = createContinuationExhaustedError({
    kind: "incomplete_empty",
    finishReason: "stop",
    stopKind: "reasoning",
  });
  assert.equal(error.context?.reason, "empty_model_response");
  assert.equal(error.context?.providerCode, "reasoning_only_response");
  assert.match(JSON.stringify(persistedError.data.attribution), /reasoning_only_response/);
  assert.doesNotMatch(error.message, /no usage|invalid request/i);
});

test("blank stops share the empty budget and cannot override an explicit provider reason", () => {
  const blank = { ...stopped, stopKind: "blank" as const };
  for (const finishReason of ["stop", "end_turn", "completed"]) {
    assert.equal(classifyIncompleteEmptyContinuation({ ...blank, finishReason }), "continue");
  }
  for (const rawFinishReason of ["safety", "max_tokens", "refusal", "pause_turn"]) {
    assert.equal(classifyIncompleteEmptyContinuation({ ...blank, rawFinishReason }), "none");
  }
  for (const finishReason of ["stop", "other", "unknown", "error"]) {
    assert.equal(
      classifyIncompleteEmptyContinuation({
        ...blank,
        finishReason,
        rawFinishReason: undefined,
        continuationCount: 1,
      }),
      "exhausted",
    );
  }
});

test("a previous blank stop cannot classify an unmarked artifact or refusal as another blank", () => {
  const state: TurnRequestState = {
    branchGeneration: 0,
    entries: [],
    outputTokenContinuationCount: 0,
  };
  appendIncompleteEmptyContinuation(state, "blank");
  const result = { finishReason: "stop", text: "", usage: {} };
  assert.equal(
    emptyStopKindForStep(state, {
      ...result,
      sources: [{ type: "source", sourceType: "url", id: "s" }],
    }),
    undefined,
  );
  assert.equal(
    emptyStopKindForStep(state, { ...result, providerMetadata: { rawFinishReason: "refusal" } }),
    undefined,
  );
  assert.equal(emptyStopKindForStep(state, { ...result, finishReason: "unknown" }), "blank");
  assert.equal(emptyStopKindForStep(state, { ...result, reasoningOnlyStop: true }), "blank");
});
