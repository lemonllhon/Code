import assert from "node:assert/strict";
import test from "node:test";
import {
  providerExecutionPolicySchema,
  resolveProviderExecutionPolicy,
  isSafePrivacyPattern,
} from "./provider-execution-policy.js";

test("one global execution policy applies without provider or model overrides", () => {
  const global = {
    context: { targetTokens: 128_000, mode: "custom" as const },
    privacy: { emails: true, words: ["fixture"] },
  };
  const result = resolveProviderExecutionPolicy(global);
  assert.equal(result.context.targetTokens, 128_000);
  assert.equal(result.context.mode, "custom");
  assert.equal(result.privacy.secrets, true);
  assert.equal(result.privacy.emails, true);
  assert.deepEqual(result.privacy.words, ["fixture"]);
  assert.deepEqual(global.privacy.words, ["fixture"]);
  assert.equal(resolveProviderExecutionPolicy().context.targetTokens, 192_000);
});
test("invalid targets, oversized values and unsafe rules are rejected before save", () => {
  for (const targetTokens of [0, -1, 8_000_001, Infinity, 1.5])
    assert.equal(
      providerExecutionPolicySchema.safeParse({ context: { targetTokens } }).success,
      false,
    );
  for (const pattern of ["(a+)+", "(a|aa)*", "(?=a)a", "(a)\\1", "[", "a**"])
    assert.equal(isSafePrivacyPattern(pattern), false);
  assert.equal(isSafePrivacyPattern("fixture-[A-Z0-9]{8,20}"), true);
  assert.equal(
    providerExecutionPolicySchema.safeParse({ privacy: { words: ["x".repeat(257)] } }).success,
    false,
  );
});
