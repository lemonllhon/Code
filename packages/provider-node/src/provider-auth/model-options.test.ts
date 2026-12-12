import assert from "node:assert/strict";
import test from "node:test";
import { compileModelOptionMaps } from "@lcode/model-option-map";
import {
  completeNewModelSelection,
  ModelConfig,
  ModelConfigRules,
  resolveModelSelectionSpeed,
} from "@lcode/provider";
import type { AuthModel } from "./driver.js";
import { createAuthModelOptionSpecs } from "./model-options.js";
import { prepareResponses } from "./native/openai-request.js";
import { googleMetadata } from "./native/google-capabilities.js";
import { geminiRequest } from "./native/google-wire.js";
import { record } from "./native/common.js";
import { OpenAIAuthDriver } from "./native/openai.js";

const base: AuthModel = {
  id: "m",
  name: "Model",
  protocol: "anthropic-messages",
  baseURL: "https://fixture.invalid",
};
test("OAuth model variants send selected thinking budget and maximum output through the existing map", () => {
  const specs = createAuthModelOptionSpecs({
    ...base,
    maxOutputTokens: 32000,
    reasoningVariants: [
      { id: "high", options: { thinking: { type: "enabled", budgetTokens: 16000 } } },
      { id: "low", options: { thinking: { type: "enabled", budgetTokens: 4000 } } },
    ],
  });
  assert.deepEqual(specs.reasoningLevel.values, ["default", "low", "high"]);
  assert.equal(specs.maxOutputTokens.max, 32000);
  assert.deepEqual(
    structuredClone(
      compileModelOptionMaps(specs).apply(
        {},
        {
          reasoningLevel: "low",
          maxOutputTokens: 8000,
          speed: "default",
        },
      ),
    ),
    {
      thinking: { type: "enabled", budget_tokens: 4000 },
      max_tokens: 8000,
    },
  );
});
test("OAuth native efforts and service tiers preserve actual Responses request parameters", () => {
  const specs = createAuthModelOptionSpecs({
    ...base,
    protocol: "openai-responses",
    reasoningEfforts: ["high", "low"],
    serviceTiers: ["priority"],
  });
  assert.deepEqual(specs.reasoningLevel.values, ["default", "low", "high"]);
  assert.deepEqual(
    structuredClone(
      compileModelOptionMaps(specs).apply(
        {},
        {
          reasoningLevel: "high",
          maxOutputTokens: 4096,
          speed: "priority",
        },
      ),
    ),
    {
      reasoning: { effort: "high" },
      max_output_tokens: 4096,
      service_tier: "priority",
    },
  );
});
for (const [protocol, speedField, fast, outputField] of [
  ["openai-chat-completions", "service_tier", "priority", "max_tokens"],
  ["openai-responses", "service_tier", "priority", "max_output_tokens"],
  ["anthropic-messages", "speed", "fast", "max_tokens"],
] as const) {
  test(`${protocol} OAuth with no additional published tier offers Default and opt-in Fast`, () => {
    const specs = createAuthModelOptionSpecs({ ...base, protocol });
    assert.deepEqual(specs.reasoningLevel.values, ["default"]);
    assert.deepEqual(specs.speed?.values, ["default", "fast"]);
    const mapping = compileModelOptionMaps(specs);
    const options = { reasoningLevel: "default", maxOutputTokens: 1024 };
    assert.deepEqual(
      structuredClone(mapping.apply({ [speedField]: fast }, { ...options, speed: "default" })),
      { [outputField]: 1024 },
    );
    assert.deepEqual(structuredClone(mapping.apply({}, { ...options, speed: "fast" })), {
      [outputField]: 1024,
      [speedField]: fast,
    });
  });
}

test("OAuth fallback preference survives Registry resolution and active selection defaults to Default", () => {
  const rules = new ModelConfigRules([
    {
      type: "model",
      modelMatch: ".*",
      config: ModelConfig.fromData({
        optionSpecs: {
          speed: { values: ["standard", "fast"], map: "{}" },
        },
      }),
    },
    {
      type: "provider-model",
      providerId: "oauth:fixture",
      modelId: "m",
      config: ModelConfig.fromData({ optionSpecs: createAuthModelOptionSpecs(base) }),
    },
  ]);
  const model = rules.resolve({
    providerId: "oauth:fixture",
    modelId: "m",
    apiType: "anthropic-messages",
    baseUrl: "https://fixture.invalid",
  });
  const config = model.toJSON();
  const speed = config.optionSpecs?.speed;
  assert.deepEqual(speed?.values, ["default", "fast"]);
  assert.ok(speed?.map && speed.values && speed.defaultValue === "default");
  const providerId = "oauth:fixture";
  const modelId = "m";
  const registry = {
    providers: [
      {
        providerId,
        models: [
          {
            modelId,
            config: {
              optionSpecs: {
                reasoningLevel: { values: ["default"] },
                speed: { values: speed.values, defaultValue: speed.defaultValue },
              },
            },
          },
        ],
      },
    ],
  };
  const selection = { providerId, modelId };
  assert.equal(
    completeNewModelSelection(registry, selection, { speed: "highest" })?.options?.speed,
    "default",
  );
  assert.equal(resolveModelSelectionSpeed(registry, selection).options?.speed, "default");
  const manual = { ...selection, options: { reasoningLevel: "default", speed: "fast" } };
  assert.equal(resolveModelSelectionSpeed(registry, manual), manual);
});

test("OAuth speed metadata distinguishes default-only from unknown capability", () => {
  const model = { ...base, protocol: "openai-responses" as const };
  for (const serviceTiers of [[], ["default"]])
    assert.deepEqual(createAuthModelOptionSpecs({ ...model, serviceTiers }).speed.values, [
      "default",
    ]);
  assert.deepEqual(createAuthModelOptionSpecs(model).speed.values, ["default", "fast"]);
});

for (const tier of ["fast", "priority", "ultrafast"]) {
  test(`OAuth declared ${tier} survives the catalog map and Codex request preparation`, () => {
    const specs = createAuthModelOptionSpecs({
      ...base,
      protocol: "openai-responses",
      serviceTiers: [tier],
    });
    assert.deepEqual(specs.speed?.values, ["default", tier]);
    const mapped = compileModelOptionMaps(specs).apply(
      {},
      { reasoningLevel: "default", maxOutputTokens: 1024, speed: tier },
    );
    assert.equal(
      prepareResponses({ ...mapped, model: "m", input: "ping" }, "codex").service_tier,
      tier,
    );
  });
  for (const channel of ["codex", "chatgpt-api"] as const) {
    test(`${channel} final OAuth HTTP request retains ${tier} without changing authentication or replaying inference`, async () => {
      const sent: Request[] = [];
      const driver = new OpenAIAuthDriver(channel, async (input, init) => {
        sent.push(new Request(input, init));
        return new Response('data: {"type":"response.completed","response":{"output":[]}}\n\n', {
          headers: { "content-type": "text/event-stream" },
        });
      });
      try {
        const response = await driver.fetch(
          new Request(
            channel === "codex"
              ? "https://chatgpt.com/backend-api/codex/responses"
              : "https://api.openai.com/v1/responses",
            {
              method: "POST",
              body: JSON.stringify({
                model: "fixture",
                input: "ping",
                service_tier: tier,
                stream: true,
              }),
            },
          ),
          {
            routingSingleAttempt: true,
            read: async () => ({
              type: "oauth",
              access: "fixture-token",
              expires: Date.now() + 3_600_000,
              accountId: "fixture-account",
            }),
            write: async () => {
              throw Error("speed must not change credentials");
            },
          },
        );
        await response.text();
        assert.equal(sent.length, 1);
        assert.equal(((await sent[0]!.json()) as Record<string, unknown>).service_tier, tier);
        assert.equal(sent[0]!.headers.get("authorization"), "Bearer fixture-token");
      } finally {
        driver.dispose();
      }
    });
  }
}

test("Google catalog thinking options reach the shared Anthropic wire adapter", () => {
  const specs = createAuthModelOptionSpecs({
    ...base,
    reasoningVariants: [
      { id: "high", options: { thinkingConfig: { includeThoughts: true, thinkingLevel: "high" } } },
      { id: "low", options: { thinkingConfig: { thinkingBudget: 4096 } } },
    ],
  });
  const mapping = compileModelOptionMaps(specs);
  assert.deepEqual(
    structuredClone(
      mapping.apply({}, { reasoningLevel: "high", maxOutputTokens: 16000, speed: "default" }),
    ),
    {
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      max_tokens: 16000,
    },
  );
  assert.deepEqual(
    structuredClone(
      mapping.apply({}, { reasoningLevel: "low", maxOutputTokens: 16000, speed: "default" }),
    ),
    {
      thinking: { type: "enabled", budget_tokens: 4096 },
      max_tokens: 16000,
    },
  );
});

for (const channel of ["codex", "chatgpt-api"] as const) {
  test(`${channel} reads all OpenAI catalog speed tier formats for a future model`, async (t) => {
    const driver = new OpenAIAuthDriver(channel, async () =>
      Response.json({
        models: [
          {
            slug: "future-model",
            visibility: "list",
            service_tiers: [{ id: "priority" }],
            additional_speed_tiers: ["fast", "ultrafast"],
            supported_service_tiers: ["flex", "invalid"],
          },
          { slug: "default-only", visibility: "list", service_tiers: [] },
          { slug: "undeclared", visibility: "list" },
        ],
      }),
    );
    t.after(() => driver.dispose());
    const [model, defaultOnly, undeclared] = await driver.models({
      read: async () => ({
        type: "oauth",
        access: "fixture-token",
        expires: Date.now() + 3_600_000,
        accountId: "fixture-account",
      }),
      write: async () => {},
    });
    assert.ok(model && defaultOnly && undeclared);
    assert.deepEqual(createAuthModelOptionSpecs(defaultOnly).speed.values, ["default"]);
    assert.deepEqual(createAuthModelOptionSpecs(undeclared).speed.values, ["default", "fast"]);
    const specs = createAuthModelOptionSpecs(model, true);
    assert.deepEqual(specs.speed.values, ["default", "priority", "ultrafast", "flex"]);
    assert.equal(specs.speed.defaultValue, "default");
    for (const tier of ["ultrafast", "flex"]) {
      const body = compileModelOptionMaps(specs).apply(
        {},
        { reasoningLevel: "default", maxOutputTokens: 1024, speed: tier },
      );
      assert.equal(prepareResponses(body, channel).service_tier, tier);
    }
  });
}

test("Google account catalog, option map and request bridge agree on levels and budgets", () => {
  for (const [id, level, field, expected] of [
    ["gemini-2.5-flash", "off", "thinkingBudget", 0],
    ["gemini-2.5-pro", "medium", "thinkingBudget", 8192],
    ["gemini-3-flash", "minimal", "thinkingLevel", "minimal"],
    ["gemini-4-argon", "medium", "thinkingLevel", "medium"],
  ] as const) {
    const specs = createAuthModelOptionSpecs({ ...base, id, ...googleMetadata(id, {}) });
    assert.ok(specs.reasoningLevel.values.includes(level));
    const body = compileModelOptionMaps(specs).apply(
      { model: id },
      { reasoningLevel: level, maxOutputTokens: 32000, speed: "default" },
    );
    const thinking = record(record(geminiRequest(body).generationConfig).thinkingConfig);
    assert.equal(thinking[field], expected);
    assert.equal(
      thinking[field === "thinkingBudget" ? "thinkingLevel" : "thinkingBudget"],
      undefined,
    );
  }
});
