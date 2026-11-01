import assert from "node:assert/strict";
import test from "node:test";
import { lcodeWorkspaceGenerateTextResultSchema } from "@lcode/shared";
import { normalizeUsage } from "./runner-normalization.js";

test("real adapter usage survives the auxiliary protocol for absent, zero and positive cache evidence", () => {
  for (const raw of [
    undefined,
    { prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
    { prompt_tokens_details: { cached_tokens: 12, cache_write_tokens: 4 } },
  ]) {
    const usage = normalizeUsage({ inputTokens: 50, outputTokens: 20, totalTokens: 70 }, raw);
    const result = {
      text: "fix: preserve auxiliary results",
      selection: { providerId: "fixture", modelId: "model" },
      finishReason: "stop",
      usage,
    };
    const wire = JSON.parse(JSON.stringify(result));
    const parsed = lcodeWorkspaceGenerateTextResultSchema.parse(wire);
    assert.deepEqual(parsed, wire);
    assert.equal(parsed.usage?.cacheReadTokensReported, raw !== undefined);
    assert.equal(parsed.usage?.cacheWriteTokensReported, raw !== undefined);
  }
});
