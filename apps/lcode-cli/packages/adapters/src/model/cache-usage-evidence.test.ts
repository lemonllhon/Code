import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUsage } from "./runner-normalization.js";

test("SDK default zero needs original provider evidence; explicit zero and positives survive", () => {
  const sdk = { inputTokenDetails: { noCacheTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } };
  assert.equal(normalizeUsage(sdk).cacheWriteTokens, undefined);
  assert.equal(normalizeUsage(sdk).cacheReadTokensReported, false);
  const explicit = normalizeUsage(sdk, {
    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
  });
  assert.equal(explicit.cacheWriteTokensReported, true);
  assert.equal(explicit.cacheWriteTokens, 0);
  assert.equal(explicit.cacheReadTokensReported, true);
  const positive = normalizeUsage({
    inputTokenDetails: { cacheWriteTokens: 20, cacheReadTokens: 10, noCacheTokens: 0 },
  });
  assert.equal(positive.cacheWriteTokensReported, true);
});
