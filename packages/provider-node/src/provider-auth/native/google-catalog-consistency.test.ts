import assert from "node:assert/strict";
import test from "node:test";
import { googleMetadata } from "./google-capabilities.js";
import { geminiRequest } from "./google-wire.js";
import { record } from "./common.js";

test("shared Google wire omits unsupported thinking controls for fixed-reasoning models", () => {
  for (const model of ["gpt-oss-120b-medium", "claude-sonnet-4-6"])
    assert.equal(
      record(
        geminiRequest({ model, thinking: { type: "adaptive" }, output_config: { effort: "high" } })
          .generationConfig,
      ).thinkingConfig,
      undefined,
    );
});

for (const model of [
  "gemini-3-flash",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-image",
])
  test(`${model} publishes only valid levels and encodes its advertised minimal level`, () => {
    const capabilities = googleMetadata(model, {});
    assert.deepEqual(
      capabilities.reasoningVariants?.map((v) => v.id),
      model.includes("image") ? ["minimal", "high"] : ["minimal", "low", "medium", "high"],
    );
    const config = record(
      geminiRequest({ model, thinking: { type: "adaptive" }, output_config: { effort: "minimal" } })
        .generationConfig,
    );
    assert.equal(record(config.thinkingConfig).thinkingLevel, "minimal");
  });

test("Gemini 3.8 excludes minimal and image off uses a valid level", () => {
  assert.deepEqual(
    googleMetadata("gemini-3.8-flash", {}).reasoningVariants?.map((v) => v.id),
    ["low", "medium", "high"],
  );
  assert.equal(
    record(
      record(
        geminiRequest({
          model: "gemini-3.8-flash",
          thinking: { type: "adaptive" },
          output_config: { effort: "minimal" },
        }).generationConfig,
      ).thinkingConfig,
    ).thinkingLevel,
    "high",
  );
  assert.equal(
    record(
      record(
        geminiRequest({ model: "gemini-3.1-flash-image", thinking: { type: "disabled" } })
          .generationConfig,
      ).thinkingConfig,
    ).thinkingLevel,
    "high",
  );
});

test("Claude thinking budget fits the actual requested output instead of causing a vendor 400", () => {
  const build = (max_tokens: number) =>
    record(
      geminiRequest({
        model: "claude-opus-4-6-thinking",
        max_tokens,
        thinking: { type: "adaptive" },
        output_config: { effort: "max" },
      }).generationConfig,
    ).thinkingConfig;
  assert.equal(build(64), undefined);
  assert.equal(record(build(4096)).thinkingBudget, 4095);
  assert.equal(record(build(65536)).thinkingBudget, 32768);
});

test("newly enabled Gemini 4 uses level controls in the shared Google wire adapter", () => {
  const capabilities = googleMetadata("gemini-4-argon", {});
  assert.deepEqual(
    capabilities.reasoningVariants?.map((v) => v.id),
    ["low", "medium", "high"],
  );
  const config = record(
    record(
      geminiRequest({
        model: "gemini-4-argon",
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
      }).generationConfig,
    ).thinkingConfig,
  );
  assert.equal(config.thinkingLevel, "medium");
  assert.equal(config.thinkingBudget, undefined);
  assert.throws(
    () =>
      geminiRequest({
        model: "gemini-4-argon",
        thinking: { type: "enabled", budget_tokens: 8192 },
      }),
    /reasoning level/u,
  );
});
