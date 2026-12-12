import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  ModelConfigRules,
  ProviderConfigMap,
  ProviderConfigResolver,
  ProviderRegistry,
  normalizeModelSelection,
  parseLCodeBuiltinModelConfigRules,
  parseModelConfig,
  parseProviderConfig,
  projectModelSelectionProviderView,
  resolveEffectiveModelSelection,
  type ModelConfigRule,
  type ProviderApiType,
} from "../src/index.js";

const bundled = JSON.parse(await readFile("config/provider/lcode-builtin.json", "utf8"));
const source = bundled.config.modelConfigRules;
const binary = ["disabled", "enabled"];
const levels = ["disabled", "low", "medium", "high", "xhigh"];
const active = structuredClone(source);
active.modelRules[0].config.optionSpecs.reasoningLevel.values = binary;
const providerId = "custom";
const modelId = "gpt-6.3-astra";
const selection = { providerId, modelId, options: { reasoningLevel: "enabled", speed: "fast" } };
const config = (values: string[]) =>
  parseModelConfig({ optionSpecs: { reasoningLevel: { values } } });
function resolve(
  apiType: ProviderApiType = "openai-responses",
  id = modelId,
  extra: ModelConfigRule[] = [],
  personal = parseModelConfig({ enabled: true }),
  data = active,
) {
  const rules = parseLCodeBuiltinModelConfigRules(data);
  const result = new ProviderConfigResolver().resolve({
    lcodeBuiltinProviders: ProviderConfigMap.empty(),
    accountProviders: ProviderConfigMap.empty(),
    personalProviders: new ProviderConfigMap([
      [
        providerId,
        parseProviderConfig({
          group: "standard-personal",
          api: { type: apiType, baseUrl: "https://gateway.test/v1" },
          access: { type: "api-key", apiKey: "fixture" },
          personalModelIds: [id],
        }),
      ],
    ]),
    personalModels: ModelConfigRules.empty().setExact(providerId, id, personal, true),
    lcodeBuiltinModelRules: new ModelConfigRules([...rules.rules(), ...extra]),
  });
  const registry = new ProviderRegistry(result.registryProviders);
  const model = registry.getModel(providerId, id)!;
  return {
    registry,
    model,
    levels: model?.config.optionSpecs.reasoningLevel.values,
    candidate: result.resolvedProviders[0]!.models[0]!,
  };
}

test("Active global toggle uses the Responses mapping for all four custom models", () => {
  for (const id of [modelId, "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra"]) {
    const result = resolve("openai-responses", id);
    assert.deepEqual(result.levels, levels);
    assert.equal(result.candidate.reasoningSource, "openai-responses");
    assert.equal(result.model.legacyEnabledAsHigh, true);
  }
});

test("only compatible families inherit protocol levels, explicit limits survive", () => {
  assert.deepEqual(resolve("openai-chat-completions").levels, levels);
  assert.deepEqual(resolve("openai-chat-completions", "other").levels, binary);
  assert.deepEqual(resolve("anthropic-messages", "claude-sonnet-4-6").levels, levels.slice(0, -1));
  assert.deepEqual(resolve("anthropic-messages", "other").levels, binary);
  const family: ModelConfigRule = {
    type: "model",
    modelMatch: ".*gpt-6.*",
    config: config(["low", "high"]),
  };
  const exact: ModelConfigRule = {
    type: "model",
    modelMatch: "gpt-6[.]3-astra",
    config: config(["high"]),
  };
  const site: ModelConfigRule = {
    type: "provider-site",
    modelMatch: ".*",
    baseUrlMatch: "https://gateway[.]test/v1",
    config: config(binary),
  };
  assert.deepEqual(resolve(undefined, modelId, [family]).levels, ["low", "high"]);
  assert.deepEqual(resolve(undefined, modelId, [exact, family]).levels, ["high"]);
  assert.deepEqual(resolve(undefined, modelId, [family, site]).levels, binary);
  assert.deepEqual(
    resolve(undefined, modelId, [family, site], config(["minimal", "ultra"])).levels,
    ["minimal", "ultra"],
  );
  assert.deepEqual(
    resolve(
      undefined,
      modelId,
      [],
      parseModelConfig({
        optionSpecs: { reasoningLevel: { map: '{"thinking": reasoningLevel == "enabled"}' } },
      }),
    ).levels,
    binary,
  );
  assert.equal(
    resolve(undefined, modelId, [], parseModelConfig({ optionSpecs: { reasoningLevel: null } }))
      .model,
    undefined,
  );
});

test("legacy enabled resolves to the same wire high only for protocol defaults, across registry projections", () => {
  for (const data of [active, source]) {
    const { registry } = resolve(undefined, modelId, [], undefined, data);
    const view = registry.getView();
    const effective = resolveEffectiveModelSelection({
      registry: view,
      selection,
      classifyProvider: () => "ordinary",
    });
    assert.deepEqual(effective.effectiveSelection?.options, {
      reasoningLevel: "high",
      speed: "fast",
    });
    const providers = view.providers.map((p) => projectModelSelectionProviderView(p));
    assert.equal(
      normalizeModelSelection({ providers }, selection)?.options?.reasoningLevel,
      "high",
    );
    assert.equal(selection.options.reasoningLevel, "enabled");
  }
  const { registry } = resolve(undefined, modelId, [], config(["low", "high"]));
  assert.equal(normalizeModelSelection(registry.getView(), selection)?.options, undefined);
});

test("a specific mapping survives a lower priority generic protocol rule", () => {
  const map = '{"thinking":reasoningLevel == "enabled"}';
  const data = structuredClone(active);
  data.modelRules.push({
    modelMatch: "custom",
    config: { optionSpecs: { reasoningLevel: { values: binary, map } } },
  });
  const { model } = resolve("openai-responses", "custom", [], undefined, data);
  assert.equal(model.config.optionSpecs.reasoningLevel.map, map);
  assert.deepEqual(model.config.optionSpecs.reasoningLevel.values, binary);
});
