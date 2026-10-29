import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelRetryBudget,
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type Model,
  type ModelRequestAdmission,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { createRuntimeModel } from "./runtime-model.js";

for (const taskType of [undefined, "workflow_child"] as const)
  test(`${taskType ?? "main"} Runtime layer remains authoritative in a bound lazy model`, async () => {
    const admission: ModelRequestAdmission = {
      async acquire() {
        throw new Error("fixture unused");
      },
    };
    const budget =
      taskType === "workflow_child" ? ModelRetryBudget.Unbounded : ModelRetryBudget.Default;
    let factories = 0;
    const base = {
      providerId: "fixture",
      modelId: "fixture",
      properties: {},
      optionSpecs: {},
      options: {},
      bind() {
        return this;
      },
      streamText() {
        return {
          [Symbol.asyncIterator]() {
            factories++;
            const context = getCurrentModelInvocationContext();
            assert.equal(context?.modelRequestAdmission, admission);
            assert.equal(context?.modelRetryBudget, budget);
            assert.equal(context?.metadata?.owner, "caller");
            return (async function* () {
              assert.equal(getCurrentModelInvocationContext(), context);
              yield { type: "text_delta" as const, text: "fixture" };
            })();
          },
        };
      },
    } as unknown as Model;
    const model = createRuntimeModel(
      {
        config: { taskType },
        modelRequestAdmission: admission,
        modelFactory: () => base,
      } as unknown as AgentRuntimeInternal,
      { selection: { providerId: "fixture", modelId: "fixture" } },
    ).bind({});
    const stream = runWithModelInvocationContext(
      { metadata: { owner: "caller" }, modelRetryBudget: ModelRetryBudget.SingleAttempt },
      () => model.streamText({ messages: [] }),
    );
    assert.equal(factories, 0);
    for await (const event of stream) assert.equal(event.type, "text_delta");
    assert.equal(factories, 1);
    assert.equal(getCurrentModelInvocationContext(), undefined);
  });
