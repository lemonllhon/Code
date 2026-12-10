import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ModelConfig, parseLCodeBuiltinModelConfigRules } from "@lcode/provider";
import { testProviderModelConnectivity } from "../lcode-protocol/workspace-model-runtime.js";
import type { LCodeProtocolAgentServerContext } from "../lcode-protocol/server-types.js";
import { matrixFixture } from "./testing/global-policy-wire-fixture.js";

const source = JSON.parse(
  await readFile(
    new URL("../../../../../../config/provider/lcode-builtin.json", import.meta.url),
    "utf8",
  ),
);
const rules = parseLCodeBuiltinModelConfigRules(source.config.modelConfigRules);
const modelId = "fixture-output-token-probe";

for (const [apiType, field] of [
  ["openai-chat-completions", "max_completion_tokens"],
  ["openai-responses", "max_output_tokens"],
  ["anthropic-messages", "max_tokens"],
] as const) {
  test(`${apiType} range measurement uses the actual temporary Runner request`, async (t) => {
    const { fixture, measure } = await harness(t, apiType, field);
    const result = await measure();
    assert.deepEqual(result, {
      success: true,
      outputTokens: { source: "measured", acceptedThrough: 4096, rejectedAt: 4480 },
    });
    const requests = fixture.requests.map(({ body }) => JSON.parse(body));
    assert.equal(requests.length, 8);
    assert.ok(
      requests.every((body) => body.model === modelId && body[field] > 0 && !body.tools?.length),
    );
    assert.ok(requests.every((body) => !body.metadata?.user_id));
    assert.equal(new Set(requests.map((body) => body[field])).size, 8);
  });
}

test("a map that drops the completion budget is stopped before the provider", async (t) => {
  const { fixture, measure } = await harness(
    t,
    "openai-chat-completions",
    "max_completion_tokens",
    "{}",
  );
  assert.deepEqual(await measure(), { success: true, outputTokens: { source: "unknown" } });
  assert.equal(fixture.requests.length, 0);
});

async function harness(
  t: test.TestContext,
  apiType: "openai-chat-completions" | "openai-responses" | "anthropic-messages",
  field: "max_completion_tokens" | "max_output_tokens" | "max_tokens",
  map?: string,
) {
  const providerId = `custom:${apiType}`;
  const config = rules.resolve({ providerId, apiType, modelId }).overlay(
    ModelConfig.fromData({
      optionSpecs: { maxOutputTokens: { max: 512, ...(map ? { map } : {}) } },
    }),
  );
  const fixture = await matrixFixture(t, "on", [], {
    providerId,
    modelId,
    config,
    maxAcceptedOutputTokens: 4096,
    outputTokenField: field,
  });
  const workspace = { workspacePath: fixture.dir, workspaceKey: fixture.dir };
  const context = {
    deps: {},
    sessions: new Map([["fixture", { workspace, app: fixture.app }]]),
  } as unknown as LCodeProtocolAgentServerContext;
  return {
    fixture,
    measure: () =>
      testProviderModelConnectivity(context, {
        workspace,
        selection: { providerId, modelId },
        mode: "temporary",
        measureOutputTokens: true,
      }),
  };
}
