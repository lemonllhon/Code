import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelConfig,
  ModelSelectionFacade,
  completeNewModelSelection,
  parseProviderConfig,
} from "../src/index.js";
import { createMembershipFixture, manualModelConfig } from "./model-membership.fixture.js";

for (const type of ["openai-chat-completions", "openai-responses"] as const) {
  test(`${type}: installed models with a speed-less Active config offer opt-in Fast`, async (t) => {
    const f = await createMembershipFixture(t);
    const providerId = "personal";
    const modelId = "Custom";
    const input = { providerId, modelId };
    await f.overlay(providerId, parseProviderConfig({ api: { type } }));
    await f.settings.savePersonalModelDraft({
      providerId,
      originalModelId: modelId,
      nextModelId: modelId,
      personalConfig: manualModelConfig.toJSON(),
      useRecommendedConfig: false,
      basedOnRevision: f.settings.getView().revision,
    });
    const view = new ModelSelectionFacade(f.registry).getView();
    const expected = ["default", "fast"];
    assert.deepEqual(
      f.registry.getModel(providerId, modelId)?.config.optionSpecs.speed?.values,
      expected,
    );
    assert.deepEqual(
      f.settings.resolveModelConfig(input).effectiveConfig.optionSpecs?.speed?.values,
      expected,
    );
    assert.deepEqual(
      f.registry.resolveTemporaryModel(input).model.config.optionSpecs.speed?.values,
      expected,
    );
    assert.equal(
      completeNewModelSelection(view, input, { speed: "highest" })?.options?.speed,
      "default",
    );
    assert.equal(
      f.repository.snapshot.models.getExact(providerId, modelId)?.optionSpecs?.speed,
      undefined,
    );
    assert.equal(f.registry.getModel("template", "Base")?.config.optionSpecs.speed, undefined);

    await f.repository.update((snapshot) => ({
      ...snapshot,
      models: snapshot.models.setExact(
        providerId,
        modelId,
        ModelConfig.fromData({ optionSpecs: { speed: null } }),
        true,
      ),
    }));
    await f.registry.refresh("explicit-speed-disabled");
    assert.equal(f.registry.getModel(providerId, modelId)?.config.optionSpecs.speed, null);
    await f.settings.setPersonalModelEnabled(providerId, modelId, true, []);
    assert.deepEqual(f.registry.getModel(providerId, modelId)?.config.optionSpecs.speed?.values, [
      "default",
    ]);
    await f.settings.setPersonalModelEnabled(providerId, modelId, true, ["ultrafast"]);
    assert.deepEqual(f.registry.getModel(providerId, modelId)?.config.optionSpecs.speed?.values, [
      "default",
      "ultrafast",
    ]);
  });
}
