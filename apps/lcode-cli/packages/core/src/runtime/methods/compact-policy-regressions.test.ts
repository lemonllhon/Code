import assert from "node:assert/strict";
import test from "node:test";
import { CompactPhase, CompactReason } from "@lcode/contracts";
import { resolveProviderExecutionPolicyForProvider } from "@lcode/shared/provider-execution-policy";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { autoCompactIfNeeded, reactiveCompactAfterContextExceeded } from "./compact.js";
import type { AutoCompactLoopContext } from "./turn-loop-state.js";

for (const scoped of [false, true]) {
  test(`${scoped ? "provider" : "global"} compression off also prevents reactive overflow compression`, async () => {
    const { runtime, model } = createMockRuntime({ compact: { enabled: true } });
    Object.assign(model, {
      executionPolicy: resolveProviderExecutionPolicyForProvider(
        scoped
          ? {
              context: { enabled: true },
              providers: { "test-provider": { context: { enabled: false } } },
            }
          : { context: { enabled: false } },
        "test-provider",
      ),
    });
    runtime.messageHistory.addUser("requirement");
    runtime.messageHistory.addAssistant("evidence");
    runtime.messageHistory.addUser("next requirement");
    runtime.messageHistory.addAssistant("next evidence");
    let summaries = 0;
    runtime.compactActiveConversation = async () => {
      summaries++;
      throw new Error("disabled compression must not call the model");
    };
    const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
    const result = await reactiveCompactAfterContextExceeded.call(
      runtime,
      new Error("overflow"),
      runtime.rootTraceContext,
      [],
      undefined,
      {
        model,
        modelStepIndex: 1,
        rapidRefillCount: 0,
        turnRequestState: { branchGeneration: 0, entries, outputTokenContinuationCount: 0 },
      },
    );
    assert.equal(summaries, 0);
    assert.equal(result, "skipped");
    assert.equal(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), entries);
  });
}

test("first-send capacity accounts for exposed schemas rather than unused MCP registry entries", async () => {
  const { runtime, model } = createMockRuntime({
    compact: { enabled: true, workingContextTokens: 8192 },
  });
  Object.assign(model, { properties: { ...model.properties, contextWindow: 200000 } });
  for (let i = 0; i < 20; i++) {
    runtime.messageHistory.addUser(`requirement-${i}`);
    runtime.messageHistory.addAssistant("x".repeat(12000));
  }
  let summaries = 0;
  runtime.compactActiveConversation = async () => {
    summaries++;
    throw new Error("capacity-safe request should be sent");
  };
  runtime.getTools = () => [{ name: "unused", description: "x".repeat(600000), inputSchema: {} }];
  const outcome = await autoCompactIfNeeded.call(runtime, runtime.rootTraceContext, [], undefined, {
    model,
    requestTools: [],
    compactReason: CompactReason.ContextLimit,
    phase: CompactPhase.PreRequest,
    modelStepIndex: 0,
    rapidRefill: { shouldBlock: false },
    turnRequestState: {
      branchGeneration: 0,
      entries: runtime.messageHistory.borrowReadOnlyRuntimeEntries(),
      outputTokenContinuationCount: 0,
    },
  } as AutoCompactLoopContext);
  assert.equal(summaries, 0);
  assert.equal(outcome, "skipped");
});
