import assert from "node:assert/strict";
import test from "node:test";
import { advanceCacheCoverage, cacheMetricDisplay, cacheCoverageSchema } from "./cache-coverage.js";

test("explicit zero, missing fields, old records and legacy baselines remain distinct", () => {
  const zero = advanceCacheCoverage(undefined, {
    cacheWriteTokens: 0,
    cacheWriteTokensReported: true,
  });
  assert.deepEqual(cacheMetricDisplay(0, zero.write), { value: 0, partial: false });
  const mixed = advanceCacheCoverage(zero, { cacheWriteTokensReported: false });
  assert.deepEqual(cacheMetricDisplay(0, mixed.write), { value: null, partial: false });
  const old = advanceCacheCoverage(mixed, {});
  assert.equal(old.write.legacyUnknownRequests, 1);
  const positive = advanceCacheCoverage(old, { cacheWriteTokens: 20 });
  assert.deepEqual(cacheMetricDisplay(20, positive.write), { value: 20, partial: true });
  assert.deepEqual(cacheMetricDisplay(0, undefined), { value: null, partial: false });
  assert.deepEqual(cacheMetricDisplay(20, undefined), { value: 20, partial: true });
  assert.equal(advanceCacheCoverage(undefined, {}, true).read.legacyBaselineUnknown, true);
  assert.equal(cacheCoverageSchema.safeParse(positive).success, true);
  assert.equal(zero.write.reportedRequests, 1);
});
