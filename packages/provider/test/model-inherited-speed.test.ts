import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveModelSelectionSpeed,
  resolveEffectiveModelSelection,
  resolveInitialModelSelection,
  type ProviderRegistryView,
} from "../src/index.js";

const registry = {
  providers: [
    {
      providerId: "fixture",
      config: {},
      models: [
        {
          modelId: "api",
          config: {
            optionSpecs: {
              reasoningLevel: { values: ["high"] },
              speed: { values: ["standard", "fast"] },
            },
          },
        },
        {
          modelId: "oauth",
          config: {
            optionSpecs: {
              reasoningLevel: { values: ["high"] },
              speed: { values: ["default", "priority"] },
            },
          },
        },
        { modelId: "plain", config: { optionSpecs: { reasoningLevel: { values: ["high"] } } } },
      ],
    },
  ],
} as unknown as ProviderRegistryView;
const child = (modelId: string, speed?: string) => ({
  providerId: "fixture",
  modelId,
  options: { reasoningLevel: "high", ...(speed ? { speed } : {}) },
});

test("future templates inherit the running parent's speed across API/OAuth vocabulary without mutating either", () => {
  for (const [modelId, parentSpeed, expected] of [
    ["api", "fast", "fast"],
    ["api", "priority", "fast"],
    ["oauth", "fast", "priority"],
    ["oauth", "standard", "default"],
    ["api", "default", "standard"],
  ]) {
    const template = Object.freeze(child(modelId!));
    Object.freeze(template.options);
    const parent = child("parent", parentSpeed);
    const inherited = resolveModelSelectionSpeed(registry, template, parent);
    assert.equal(inherited.options?.speed, expected);
    assert.equal(template.options.speed, undefined);
    assert.equal(parent.options.speed, parentSpeed);
    assert.equal(
      resolveEffectiveModelSelection({
        selection: inherited,
        registry,
        classifyProvider: () => "ordinary",
      }).selectionIssue,
      undefined,
    );
  }
});

test("unsupported or missing speed uses the normal default; original intentions and other failures stay isolated", () => {
  for (const selection of [child("api", "standard"), child("plain")]) {
    assert.equal(
      resolveModelSelectionSpeed(registry, selection, child("parent", "fast")),
      selection,
    );
  }
  for (const parent of [undefined, child("parent")]) {
    const template = child("api");
    assert.equal(resolveModelSelectionSpeed(registry, template, parent).options?.speed, "standard");
    assert.equal(template.options.speed, undefined);
  }
  const unsupported = resolveModelSelectionSpeed(
    registry,
    child("api"),
    child("parent", "ultrafast"),
  );
  assert.equal(unsupported.options?.speed, "standard");
  assert.equal(
    resolveEffectiveModelSelection({
      selection: child("api"),
      registry,
      classifyProvider: () => "ordinary",
    }).selectionIssue,
    undefined,
  );
  for (const [modelId, speed] of [
    ["api", "standard"],
    ["oauth", "default"],
    ["plain", undefined],
  ] as const) {
    const original = child(modelId, "removed");
    const result = resolveEffectiveModelSelection({
      selection: original,
      registry,
      classifyProvider: () => "ordinary",
    });
    assert.equal(result.selectionIssue, undefined);
    assert.equal(result.effectiveSelection?.options?.speed, speed);
    assert.equal(original.options.speed, "removed");
  }
  assert.equal(
    resolveEffectiveModelSelection({
      selection: { ...child("api"), options: { reasoningLevel: "removed" } },
      registry,
      classifyProvider: () => "ordinary",
    }).selectionIssue,
    "reasoning-level-not-supported",
  );
  assert.equal(
    resolveEffectiveModelSelection({
      selection: child("missing"),
      registry,
      classifyProvider: () => "ordinary",
    }).selectionIssue,
    "model-not-found",
  );
});

test("an unavailable configured speed keeps the same default model and reasoning", () => {
  const configured = child("oauth", "removed");
  const result = resolveInitialModelSelection({ configuredDefault: configured, registry });
  assert.equal(result.source, "configured-default");
  assert.deepEqual("selection" in result ? result.selection : undefined, child("oauth", "default"));
  assert.equal(configured.options.speed, "removed");
});
