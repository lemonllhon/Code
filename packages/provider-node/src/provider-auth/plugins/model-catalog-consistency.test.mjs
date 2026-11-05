import assert from "node:assert/strict";
import test from "node:test";
import { modelList } from "./compatibility.mjs";

const provider = { api: "https://fixture.invalid/v1", npm: "@ai-sdk/anthropic" };

test("OAuth catalog respects explicit reasoning and image exclusions over stale hints", () => {
  const [model] = modelList(provider, {
    fixture: {
      name: "Fixture",
      reasoning: false,
      attachment: true,
      modalities: { input: ["text"] },
      variants: { high: { thinking: { type: "enabled", budgetTokens: 8192 } } },
      reasoningEfforts: ["high"],
    },
  });
  assert.equal(model.reasoning, false);
  assert.equal(model.images, false);
  assert.equal(model.reasoningVariants, undefined);
  assert.equal(model.reasoningEfforts, undefined);
});

test("OAuth catalog uses current SDK capabilities and keeps fixed reasoning without controls", () => {
  const [disabled, fixed, enabled] = modelList(provider, {
    disabled: {
      reasoning: true,
      attachment: true,
      modalities: { input: ["text", "image"] },
      capabilities: { reasoning: false, input: { image: false } },
    },
    fixed: { reasoning: true },
    enabled: {
      capabilities: { reasoning: true, input: { image: true } },
      variants: { low: { reasoningEffort: "low" } },
    },
  });
  assert.equal(disabled.reasoning, false);
  assert.equal(disabled.images, false);
  assert.deepEqual(disabled.inputModalities, ["text"]);
  assert.equal(fixed.reasoning, true);
  assert.equal(fixed.reasoningVariants, undefined);
  assert.equal(enabled.reasoning, true);
  assert.equal(enabled.images, true);
  assert.equal(enabled.reasoningVariants[0].id, "low");
  assert.deepEqual(enabled.inputModalities, ["text", "image"]);
});
