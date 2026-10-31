import assert from "node:assert/strict";
import test from "node:test";
import type { Model } from "@lcode/contracts";
import { resolveProviderExecutionPolicy } from "@lcode/shared";
import { resolveModelCompactConfig } from "./execution-policy.js";
import { shouldAutoCompact } from "./policy.js";
test("working target respects small capacity, protected context, manual disable and capacity mode", () => {
  const properties = { contextWindow: 1_000_000 };
  const model = {
    properties,
    executionPolicy: resolveProviderExecutionPolicy({
      context: { mode: "custom", targetTokens: 96_000 },
    }),
  } as Model;
  const policy = resolveModelCompactConfig(undefined, model);
  assert.equal(
    shouldAutoCompact({
      messages: [],
      config: { ...policy, contextWindow: properties.contextWindow },
    }).threshold,
    96000,
  );
  const small = shouldAutoCompact({ messages: [], config: { ...policy, contextWindow: 64000 } });
  assert.equal(small.threshold, 30000);
  assert.equal(properties.contextWindow, 1_000_000);
  assert.equal(resolveModelCompactConfig({ enabled: false }, model).enabled, false);
  const capacity = {
    ...model,
    executionPolicy: resolveProviderExecutionPolicy({ context: { mode: "capacity" } }),
  } as Model;
  assert.equal(resolveModelCompactConfig(undefined, capacity).workingContextTokens, 1_000_000);
});
