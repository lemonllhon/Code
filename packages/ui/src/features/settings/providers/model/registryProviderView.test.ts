import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_MODEL_PROVIDER_IDS } from "@lcode/shared";
import type { ModelSelectionView } from "@lcode/services";
import {
  formatCanonicalSubagentModelDisplay,
  formatFriendlyProviderModelDisplay,
  isInternalProviderIdentifier,
  resolveModelDisplayLabel,
  resolveProviderLabel,
} from "./registryProviderView.js";

const fixtureRegistryView = {
  revision: 1,
  providers: [
    {
      providerId: "oauth:plugin-fixture-codex",
      providerName: "Fixture Codex",
      config: { api: { type: "openai-responses" } },
      models: [
        {
          modelId: "gpt-fixture-pro",
          catalog: { name: "GPT-Fixture-Pro" },
          config: {},
        },
      ],
    },
    {
      providerId: "oauth:plugin-workbuddy:pool-2",
      providerName: "Team Assistant",
      config: { api: { type: "openai-chat-completions" } },
      models: [
        {
          modelId: "claude-fixture-4",
          catalog: { name: "Claude Fixture 4" },
          config: {},
        },
      ],
    },
    {
      providerId: "custom:12345678-1234-4234-8234-1234567890ab",
      providerName: "OpenRouter Gateway",
      config: { api: { type: "openai-chat-completions" } },
      models: [
        {
          modelId: "vendor/slash-model",
          catalog: { name: "Slash Model Display" },
          config: {},
        },
      ],
    },
    {
      providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
      providerName: "BigModel Individual Coding Plan",
      config: { api: { type: "openai-chat-completions" } },
      models: [
        {
          modelId: "glm-fixture",
          catalog: { name: "GLM-Fixture" },
          config: {},
        },
      ],
    },
  ],
} as unknown as ModelSelectionView;

test("resolves OAuth plugin and custom UUID providers to friendly provider and model display names", () => {
  assert.equal(
    formatCanonicalSubagentModelDisplay(
      "oauth:plugin-fixture-codex/gpt-fixture-pro",
      fixtureRegistryView,
    ),
    "Fixture Codex/GPT-Fixture-Pro",
  );
  assert.equal(
    formatCanonicalSubagentModelDisplay(
      "oauth:plugin-workbuddy:pool-2/claude-fixture-4$xhigh",
      fixtureRegistryView,
    ),
    "Team Assistant/Claude Fixture 4",
  );
  assert.equal(
    formatCanonicalSubagentModelDisplay(
      "custom:12345678-1234-4234-8234-1234567890ab/vendor/slash-model$high",
      fixtureRegistryView,
    ),
    "OpenRouter Gateway/Slash Model Display",
  );
  assert.equal(
    formatFriendlyProviderModelDisplay(
      {
        providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
        modelId: "glm-fixture",
      },
      fixtureRegistryView,
    ),
    "BigModel/GLM-Fixture",
  );
});

test("strips unresolved oauth/custom/builtin/UUID prefixes instead of leaking plugin IDs while preserving synthetic test IDs", () => {
  assert.equal(isInternalProviderIdentifier("oauth:plugin-fixture-codex"), true);
  assert.equal(isInternalProviderIdentifier("custom:provider-1"), true);
  assert.equal(isInternalProviderIdentifier("12345678-1234-4234-8234-1234567890ab"), true);
  assert.equal(isInternalProviderIdentifier("provider-a"), false);

  assert.equal(
    formatCanonicalSubagentModelDisplay("oauth:plugin-fixture-codex/gpt-fixture-pro", null),
    "gpt-fixture-pro",
  );
  assert.equal(
    formatCanonicalSubagentModelDisplay(
      "oauth:plugin-removed/unlisted-model$medium",
      fixtureRegistryView,
    ),
    "unlisted-model",
  );
  assert.equal(resolveProviderLabel("oauth:plugin-removed", fixtureRegistryView), "");
  assert.equal(resolveProviderLabel("provider-a", null), "provider-a");
  assert.equal(resolveModelDisplayLabel("provider-a", "model-a", null), "model-a");
  assert.equal(
    formatFriendlyProviderModelDisplay({ providerId: "provider-a", modelId: "model-a" }, null),
    "provider-a/model-a",
  );
});
