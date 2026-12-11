import assert from "node:assert/strict";
import test from "node:test";
import { runWithModelInvocationContext } from "@lcode/contracts";
import { compileModelOptionMaps } from "@lcode/model-option-map";
import { createModelRequestBodyFetch } from "./model-request-body-fetch.js";

test("provider-default retry omits only the reasoning map from the outgoing body", async () => {
  const bodies: unknown[] = [];
  const fetchBody = createModelRequestBodyFetch({
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response();
    },
    optionMap: {
      maps: compileModelOptionMaps({
        reasoningLevel: { map: '{"reasoning":{"effort":reasoningLevel}}' },
        speed: { map: '{"service_tier":speed}' },
        maxOutputTokens: { map: '{"max_output_tokens":maxOutputTokens}' },
      }),
      values: { reasoningLevel: "high", speed: "default", maxOutputTokens: 512 },
    },
    explicitResponsesMessageType: false,
  });
  const send = () => fetchBody("https://fixture.invalid", { body: '{"model":"demo"}' });
  await send();
  await runWithModelInvocationContext({ omitReasoningOptionMap: true }, send);
  await send();
  const base = { model: "demo", service_tier: "default", max_output_tokens: 512 };
  const selected = { ...base, reasoning: { effort: "high" } };
  assert.deepEqual(bodies, [selected, base, selected]);
});
