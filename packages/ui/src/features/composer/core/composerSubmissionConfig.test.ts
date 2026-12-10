import assert from "node:assert/strict";
import test from "node:test";
import { createComposerSubmissionConfig } from "./composerSubmissionConfig.js";

const view = {
  revision: 1,
  providers: [
    {
      providerId: "custom",
      providerName: "Custom",
      models: [
        {
          modelId: "demo",
          config: {
            optionSpecs: {
              reasoningLevel: { values: ["low", "high"], map: "{}" },
              maxOutputTokens: { max: 4096, map: "{}" },
              speed: { values: ["standard", "fast"], map: "{}" },
            },
          },
        },
      ],
    },
  ],
} as never;

test("submission freezes reasoning and speed from the composer draft", () => {
  const result = createComposerSubmissionConfig(
    {
      mode: "build",
      modelSelection: {
        providerId: "custom",
        modelId: "demo",
        options: { reasoningLevel: "high", speed: "fast" },
      },
    },
    view,
  );

  assert.deepEqual(result?.modelSelection, {
    providerId: "custom",
    modelId: "demo",
    options: { reasoningLevel: "high", speed: "fast" },
  });
  assert.equal(Object.isFrozen(result?.modelSelection.options), true);
});

test("an unavailable or missing speed submits normally without changing reasoning or the draft", () => {
  for (const speed of [undefined, "removed"]) {
    const draft = {
      mode: "build",
      modelSelection: {
        providerId: "custom",
        modelId: "demo",
        options: { reasoningLevel: "high", ...(speed ? { speed } : {}) },
      },
    };
    const result = createComposerSubmissionConfig(draft, view);
    assert.deepEqual(result?.modelSelection.options, { reasoningLevel: "high", speed: "standard" });
    assert.equal(draft.modelSelection.options.speed, speed);
  }
});
