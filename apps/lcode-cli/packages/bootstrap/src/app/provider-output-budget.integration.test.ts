import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { SessionEventType, type ModelCompletePayload } from "@lcode/contracts";
import {
  ModelConfig,
  ModelConfigRules,
  extractManualModelConfig,
  parseLCodeBuiltinModelConfigRules,
  parsePersonalModelConfigRules,
} from "@lcode/provider";
import { matrixFixture } from "./testing/global-policy-wire-fixture.js";

const source = JSON.parse(
  await readFile(
    new URL("../../../../../../config/provider/lcode-builtin.json", import.meta.url),
    "utf8",
  ),
);
const rules = parseLCodeBuiltinModelConfigRules(source.config.modelConfigRules);
const providerId = "custom:openai-chat-completions";
const apiType = "openai-chat-completions";
const baseUrl = "https://fixture.example.test/v1";
const modelId = "fixture-publisher/deepseek-v4.1-flash-fp8:free";
const recommendedOutput = 8192;

test("only canonical or site-specific DeepSeek V4.1 Flash routes inherit the large budget", () => {
  const maximum = (id: string, endpoint = baseUrl) =>
    rules.resolve({ providerId, modelId: id, apiType, baseUrl: endpoint }).optionSpecs
      ?.maxOutputTokens?.max;
  assert.equal(maximum("deepseek-v4.1-flash"), 384000);
  assert.equal(maximum("DeepSeek/DeepSeek-V4-1-Flash"), 384000);
  assert.equal(maximum("deepseek-ai/DeepSeek-V4.1-Flash-1017"), 384000);
  assert.equal(maximum("deepseek-v4.1-flash", "https://opencode.ai/zen/go/v1"), 384000);
  assert.equal(maximum("fixture-publisher/deepseek-v4.1-flash-fp8"), 32000);
  assert.equal(maximum("ordinary-model"), 32000);
  assert.equal(maximum("DeepSeek/DeepSeek-V4.1-Flash:free"), recommendedOutput);
  assert.equal(maximum(modelId), recommendedOutput);
  assert.equal(maximum("deepseek-v4.1-flash-free"), recommendedOutput);

  const target = { providerId, modelId, apiType, baseUrl };
  const desktopOverride = rules
    .resolve(target)
    .overlay(ModelConfig.fromData({ optionSpecs: { maxOutputTokens: { max: 2048 } } }));
  const personal = parsePersonalModelConfigRules({
    providerModelRules: [],
    manualProviderModelRules: [
      { providerId, modelId, config: extractManualModelConfig(desktopOverride.toJSON()) },
    ],
  });
  const manual = ModelConfigRules.composeEffective(rules, personal).resolve(target);
  assert.equal(manual.optionSpecs?.maxOutputTokens?.max, 2048);
  assert.equal(
    manual.optionSpecs?.maxOutputTokens?.map,
    "{'max_completion_tokens': maxOutputTokens}",
  );
});

for (const streaming of ["on", "off"] as const) {
  test(
    `a constrained Chat Completions route works in the probe and main turn (${streaming})`,
    { timeout: 20_000 },
    async (t) => {
      const config = rules.resolve({ providerId, modelId, apiType, baseUrl });
      const f = await matrixFixture(t, streaming, [], {
        providerId,
        modelId,
        config,
        maxAcceptedOutputTokens: recommendedOutput,
      });
      const selection = {
        providerId,
        modelId,
        options: { reasoningLevel: "low", speed: "standard" },
      };
      await f.app.testModelConnectivity({ selection });
      await f.app.setModel(selection, { transient: true });
      const modelResults: ModelCompletePayload[] = [];
      await f.app.submitPrompt("fixture prompt", {
        onEvent(event) {
          if (event.type === SessionEventType.ModelComplete)
            modelResults.push(event.payload as ModelCompletePayload);
        },
      });
      assert.ok(modelResults.some((event) => event.content?.trim()));
      assert.deepEqual(
        f.requests
          .filter((request) => request.providerId === providerId)
          .map(({ body }) => {
            const parsed = JSON.parse(body);
            return {
              model: parsed.model,
              budget: parsed.max_completion_tokens,
              stream: parsed.stream === true,
            };
          }),
        [
          { model: modelId, budget: recommendedOutput, stream: true },
          { model: modelId, budget: recommendedOutput, stream: streaming === "on" },
        ],
      );
    },
  );
}

for (const streaming of ["on", "off"] as const) {
  test(
    `a gateway's exact output ceiling repairs both the probe and main turn (${streaming})`,
    { timeout: 20_000 },
    async (t) => {
      const modelId = "unknown-chat-model";
      const initial = 128000;
      const maximum = 65536;
      const config = rules.resolve({ providerId, modelId, apiType, baseUrl }).overlay(
        ModelConfig.fromData({
          optionSpecs: {
            maxOutputTokens: { max: initial, map: "{'max_tokens': maxOutputTokens}" },
          },
        }),
      );
      const f = await matrixFixture(t, streaming, [], {
        providerId,
        modelId,
        config,
        maxAcceptedOutputTokens: maximum,
        outputTokenField: "max_tokens",
        reportExactOutputLimit: true,
      });
      const selection = {
        providerId,
        modelId,
        options: { reasoningLevel: "high", speed: "standard" },
      };
      await f.app.testModelConnectivity({ selection, mode: "temporary" });
      await f.app.setModel(selection, { transient: true });
      const results: ModelCompletePayload[] = [];
      await f.app.submitPrompt("gateway output ceiling", {
        onEvent(event) {
          if (event.type === SessionEventType.ModelComplete)
            results.push(event.payload as ModelCompletePayload);
        },
      });
      assert.ok(results.some((event) => event.content?.trim()));
      const calls = f.requests
        .filter((r) => r.providerId === providerId)
        .map(({ body }) => JSON.parse(body));
      assert.deepEqual(
        calls.map((body) => body.max_tokens),
        [initial, maximum, initial, maximum],
      );
      assert.deepEqual(
        calls.map((body) => body.reasoning_effort),
        ["none", "none", "high", "high"],
      );
      assert.equal(config.optionSpecs?.maxOutputTokens?.max, initial);
    },
  );
}
