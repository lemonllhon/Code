import assert from "node:assert/strict";
import test from "node:test";
import { CompactPhase, CompactReason } from "../deps.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { autoCompactIfNeeded } from "./compact.js";
import type { AutoCompactLoopContext } from "./turn-loop-state.js";

function fixture(window = 1_000_000) {
  const { runtime, model } = createMockRuntime({ compact: { enabled: true } });
  Object.assign(model.properties, { contextWindow: window });
  for (let i = 0; i < 8; i++) {
    runtime.messageHistory.addUser(`question-${i}`);
    runtime.messageHistory.addAssistant("x".repeat(120_000));
  }
  return { runtime, model };
}

test("first send with no candidate never waits for a soft-budget summary", async () => {
  const { runtime, model } = fixture();
  let summaries = 0;
  runtime.compactActiveConversation = async () => {
    summaries++;
    throw new Error("first send waited for summary");
  };
  const context: AutoCompactLoopContext = {
    model,
    modelStepIndex: 0,
    phase: CompactPhase.PreRequest,
    compactReason: CompactReason.ContextLimit,
    rapidRefill: { shouldBlock: false, consecutiveRapidRefills: 0, toolTurnsSinceCompact: 0 },
    turnRequestState: {
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      outputTokenContinuationCount: 0,
    },
  };
  assert.equal(
    await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, context),
    "skipped",
  );
  assert.equal(summaries, 0);
});

test("first send still compresses when the real capacity or tool definitions require it", async () => {
  for (const tools of [false, true]) {
    const { runtime, model } = fixture(tools ? 1_000_000 : 200_000);
    if (tools)
      runtime.getTools = () =>
        [{ name: "fixture", description: "x".repeat(4_000_000), inputSchema: {} }] as never;
    let summaries = 0;
    runtime.compactActiveConversation = async () => {
      summaries++;
      return { displayText: "Compacted", outcome: "compacted", entries: [], tokenCount: 1 };
    };
    const context = {
      model,
      modelStepIndex: 0,
      phase: CompactPhase.PreRequest,
      compactReason: CompactReason.ContextLimit,
      rapidRefill: { shouldBlock: false },
      turnRequestState: {
        entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
        outputTokenContinuationCount: 0,
      },
    } as AutoCompactLoopContext;
    assert.equal(
      await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, context),
      "compacted",
    );
    assert.equal(summaries, 1);
  }
});
