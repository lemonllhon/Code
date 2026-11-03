import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, createMessageId } from "../deps.js";
import type { ToolExecutionResult } from "../deps.js";
import {
  createRuntimeToolResultEntry,
  createRuntimeUserEntry,
} from "../../agent/message-history.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { persistModelStepToolResults } from "./turn-tool-result-persistence.js";
import { commitTurnRequestEntries } from "./turn-output-token-continuation.js";
import { createRegularTurnLoopState } from "./turn-loop-initialize.js";
import { createTurnCancelledError } from "../helpers/turn-errors.js";

function fixture() {
  const { runtime } = createMockRuntime();
  const controller = new AbortController();
  runtime.messageHistory.addAssistant("running", [{ id: "old-Bash", name: "Bash", input: {} }]);
  const state = {
    events: [],
    userMessageId: createMessageId(),
    turnAbortSignal: controller.signal,
    turnRequestState: {
      branchGeneration: runtime.branchGeneration,
      entries: runtime.messageHistory.toRuntimeEntries(),
      outputTokenContinuationCount: 0,
    },
  } as unknown as RegularTurnLoopState;
  const options = {
    assistantMessageId: createMessageId(),
    modelTraceContext: runtime.rootTraceContext,
  };
  const checkpoints: unknown[] = [];
  runtime.emitFileMutationCheckpoint = async (options) => {
    checkpoints.push(options);
  };
  const result = (toolCallId = "old-Bash"): ToolExecutionResult =>
    ({
      toolCallId,
      toolName: "Bash",
      success: false,
      output: "Bash was cancelled and the child process was asked to stop",
      startedAt: new Date(1),
      completedAt: new Date(2),
      durationMs: 1,
    }) as ToolExecutionResult;
  const persist = (results = [result()]) =>
    persistModelStepToolResults.call(runtime, state, options, {
      results,
      toolParts: new Map(),
      toolCallById: new Map(),
      streamedResultsById: new Map(),
    });
  return { runtime, state, controller, checkpoints, result, persist };
}

const cancelled = (error: unknown) =>
  (error as { type: string }).type === CoreErrorType.TurnCancelled;

test("a regular turn captures the current branch generation before asynchronous model/tool work", () => {
  const { runtime, model } = createMockRuntime();
  runtime.branchGeneration = 6;
  const state = createRegularTurnLoopState.call(runtime, {
    admittedModel: model,
    displayInput: "question",
    events: [],
    input: "question",
  } as never);
  runtime.branchGeneration++;
  assert.equal(state.turnRequestState.branchGeneration, 6);
});

test("only a visible text submission captures the selected image model and prompt", () => {
  const { runtime, model } = createMockRuntime();
  const selected = { ...model, modelId: "gpt-image-2" };
  const build = (overrides: Record<string, unknown> = {}) =>
    createRegularTurnLoopState.call(runtime, {
      admittedModel: model,
      submissionModel: selected,
      displayInput: "Draw a puppy",
      events: [],
      input: "Draw a puppy with runtime context",
      ...overrides,
    } as never);

  assert.deepEqual(build().imageGeneration, { model: selected, prompt: "Draw a puppy" });
  assert.equal(build({ hasAttachments: true }).imageGeneration, undefined);
  assert.equal(build({ options: { inputVisibility: "model-only" } }).imageGeneration, undefined);
  assert.equal(build({ options: { automationId: "fixture" } }).imageGeneration, undefined);
  assert.equal(build({ submissionModel: undefined }).imageGeneration, undefined);
});

test("late cancelled Bash result cannot enter either history after branch rewind", async () => {
  const f = fixture();
  f.controller.abort();
  f.runtime.branchGeneration++;
  const newHistory = [createRuntimeUserEntry("edited question")];
  f.runtime.messageHistory.replaceMessages(newHistory);
  const oldRequest = f.state.turnRequestState.entries;
  await assert.rejects(f.persist(), cancelled);
  assert.deepEqual(f.runtime.messageHistory.toRuntimeEntries(), newHistory);
  assert.equal(f.state.turnRequestState.entries, oldRequest);
  assert.equal(f.checkpoints.length, 0);
  assert.throws(
    () =>
      commitTurnRequestEntries(f.runtime, f.state.turnRequestState, [
        createRuntimeToolResultEntry("old-Bash", "Bash", "late result", true),
      ]),
    cancelled,
  );
  assert.deepEqual(f.runtime.messageHistory.toRuntimeEntries(), newHistory);
  // 新分支工具仍正常成对提交，旧取消结果不能被伪装成新分支结果。
  f.runtime.messageHistory.addAssistant("new tool", [{ id: "new-Bash", name: "Bash", input: {} }]);
  const current = {
    branchGeneration: f.runtime.branchGeneration,
    entries: f.runtime.messageHistory.toRuntimeEntries(),
    outputTokenContinuationCount: 0,
  };
  commitTurnRequestEntries(f.runtime, current, [
    createRuntimeToolResultEntry("new-Bash", "Bash", "done", false),
  ]);
  assert.equal(
    JSON.stringify(f.runtime.messageHistory.toRuntimeEntries()).includes("old-Bash"),
    false,
  );
});

test("branch change during asynchronous tool persistence rejects the late history commit", async () => {
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.runtime.persistPart = async () => {
    entered.resolve();
    await release.promise;
  };
  const batch = {
    results: [f.result()],
    toolParts: new Map([
      ["old-Bash", { partID: "part" as never, declarationIndex: 0, input: {}, startedAt: 1 }],
    ]),
    toolCallById: new Map(),
    streamedResultsById: new Map(),
  };
  const running = persistModelStepToolResults.call(
    f.runtime,
    f.state,
    {
      assistantMessageId: createMessageId(),
      modelTraceContext: f.runtime.rootTraceContext,
    },
    batch,
  );
  await entered.promise;
  f.runtime.branchGeneration++;
  const newHistory = [createRuntimeUserEntry("new branch")];
  f.runtime.messageHistory.replaceMessages(newHistory);
  release.resolve();
  await assert.rejects(running, cancelled);
  assert.deepEqual(f.runtime.messageHistory.toRuntimeEntries(), newHistory);
  assert.equal(f.checkpoints.length, 0);
});

test("same-branch Stop still commits every cancelled sibling tool result", async () => {
  const f = fixture();
  f.runtime.messageHistory.reset();
  f.runtime.messageHistory.addAssistant(
    "siblings",
    ["old-Bash", "sibling-Bash"].map((id) => ({ id, name: "Bash", input: {} })),
  );
  f.state.turnRequestState.entries = f.runtime.messageHistory.toRuntimeEntries();
  f.controller.abort();
  f.runtime.emitFileMutationCheckpoint = async (options) => {
    f.checkpoints.push(options);
    throw createTurnCancelledError(undefined);
  };
  await assert.rejects(f.persist([f.result(), f.result("sibling-Bash")]), cancelled);
  const results = f.runtime.messageHistory
    .toRuntimeEntries()
    .filter((e) => e.kind !== "attachment" && e.message.role === "tool");
  assert.equal(results.length, 2);
  assert.deepEqual(
    results.map((entry) => (entry.kind !== "attachment" ? entry.message.toolCallId : undefined)),
    ["old-Bash", "sibling-Bash"],
  );
  assert.equal(f.checkpoints.length, 2);
});
