import assert from "node:assert/strict";
import test from "node:test";
import {
  ProviderRegistry,
  ProviderConfigMap,
  parseProviderConfig,
  completeNewModelSelection,
  normalizeModelSelection,
  resolveEffectiveModelSelection,
  resolveInitialModelSelection,
  resolveModelSelectionSpeed,
  type ModelSelection,
  type Provider,
} from "../src/index.js";
import { createMembershipFixture } from "./model-membership.fixture.js";

const canonical = "oauth:antigravity-cli";
const legacy = "oauth:agy-cli";
function provider(providerId: string, speed = "default"): Provider {
  return {
    providerId,
    providerName: providerId,
    config: { access: { type: "api-key" } },
    models: [
      {
        modelId: "gemini-fixture",
        config: {
          optionSpecs: {
            reasoningLevel: { values: ["low", "high"] },
            speed: { values: [speed, "priority"] },
          },
        },
      },
    ],
  } as unknown as Provider;
}
const selection = (providerId = legacy): ModelSelection => ({
  providerId,
  modelId: "gemini-fixture",
  options: { reasoningLevel: "high", speed: "default" },
});

test("legacy Antigravity CLI selection uses the canonical registry without publishing a duplicate", () => {
  const registry = new ProviderRegistry([provider(canonical)]);
  assert.deepEqual(
    registry.listProviders().map((item) => item.providerId),
    [canonical],
  );
  assert.equal(registry.getProvider(legacy)?.providerId, canonical);
  assert.equal(
    registry.getModel(legacy, "gemini-fixture"),
    registry.getModel(canonical, "gemini-fixture"),
  );
  assert.deepEqual(registry.validateSelection(selection()), { ok: true });
  assert.deepEqual(registry.validateSelection({ ...selection(), modelId: "missing" }), {
    ok: false,
    code: "model-not-found",
    providerId: legacy,
    modelId: "missing",
  });
  assert.equal(registry.getProvider("oauth:antigravity"), undefined);
});

test("all selection entrypoints resolve the old CLI ID without mutating history or options", () => {
  const registry = new ProviderRegistry([provider(canonical)]).getView();
  const original = Object.freeze(selection());
  Object.freeze(original.options);
  const expected = selection(canonical);
  assert.deepEqual(resolveModelSelectionSpeed(registry, original), expected);
  assert.deepEqual(normalizeModelSelection(registry, original), expected);
  assert.deepEqual(completeNewModelSelection(registry, original), expected);
  assert.deepEqual(resolveInitialModelSelection({ registry, configuredDefault: original }), {
    source: "configured-default",
    selection: expected,
  });
  assert.deepEqual(
    resolveEffectiveModelSelection({
      registry,
      selection: original,
      classifyProvider: () => "ordinary",
    }),
    { effectiveSelection: expected },
  );
  assert.deepEqual(
    normalizeModelSelection(registry, { ...original, options: { reasoningLevel: "removed" } }),
    {
      providerId: canonical,
      modelId: original.modelId,
    },
  );
  assert.equal(original.providerId, legacy);
  assert.equal(original.options?.speed, "default");
  assert.equal(
    resolveEffectiveModelSelection({
      registry,
      selection: selection("oauth:antigravity"),
      classifyProvider: () => "ordinary",
    }).selectionIssue,
    "provider-not-found",
  );
});

test("an explicit provider with the old ID has priority and never borrows the canonical models", () => {
  const registry = new ProviderRegistry([provider(canonical), provider(legacy, "custom")]);
  assert.equal(registry.getProvider(legacy)?.providerId, legacy);
  const original = selection();
  const expected = { ...original, options: { reasoningLevel: "high", speed: "custom" } };
  assert.deepEqual(resolveModelSelectionSpeed(registry.getView(), original), expected);
  assert.deepEqual(completeNewModelSelection(registry.getView(), original), expected);
  assert.deepEqual(
    resolveEffectiveModelSelection({
      registry: registry.getView(),
      selection: original,
      classifyProvider: () => "ordinary",
    }),
    { effectiveSelection: expected },
  );
  registry.replace(
    [provider(canonical), { ...provider(legacy), models: [] }],
    "custom model removed",
  );
  assert.equal(registry.getModel(legacy, original.modelId), undefined);
  assert.deepEqual(registry.validateSelection(original), {
    ok: false,
    code: "model-not-found",
    providerId: legacy,
    modelId: original.modelId,
  });
});

test("temporary probes resolve a legacy CLI selection from the authoritative snapshot and keep OAuth admission", async (t) => {
  const f = await createMembershipFixture(t);
  f.account.providers = new ProviderConfigMap([
    [
      canonical,
      parseProviderConfig({
        group: "standard-personal",
        api: { type: "anthropic-messages", baseUrl: "https://agy.lcode.invalid/v1" },
        access: { type: "oauth-account", channelId: "antigravity-cli" },
        builtinModelIds: ["gemini-fixture"],
      }),
    ],
  ]);
  await f.registry.refresh("canonical-cli-account");
  const snapshot = f.registry.getSnapshot();
  const view = f.registry.getView();
  const saved = f.repository.snapshot;
  const result = f.registry.resolveTemporaryModel(selection());
  assert.equal(result.provider.providerId, canonical);
  assert.equal(result.provider.config.access.type, "oauth-account");
  assert.equal(result.model.modelId, "gemini-fixture");
  assert.equal(f.registry.getSnapshot(), snapshot);
  assert.equal(f.registry.getView(), view);
  assert.equal(f.repository.snapshot, saved);
  assert.throws(
    () => f.registry.resolveTemporaryModel({ providerId: legacy, modelId: "unoffered" }),
    /鉴权资格不可用/,
  );
  assert.throws(
    () =>
      f.registry.resolveTemporaryModel({
        providerId: "oauth:antigravity",
        modelId: "gemini-fixture",
      }),
    /不可用于临时检测/,
  );

  // 显式 API Provider 仍属于用户配置；旧名字不能使临时探测借用 CLI 的目录或凭据。
  await f.overlay(
    legacy,
    parseProviderConfig({
      group: "standard-personal",
      api: { type: "openai-chat-completions", baseUrl: "https://custom.example.test/v1" },
      access: { type: "api-key", apiKey: "fixture-only" },
      personalModelIds: ["custom"],
    }),
  );
  const custom = f.registry.resolveTemporaryModel({ providerId: legacy, modelId: "custom" });
  assert.equal(custom.provider.providerId, legacy);
  assert.equal(custom.provider.config.access.type, "api-key");
});
