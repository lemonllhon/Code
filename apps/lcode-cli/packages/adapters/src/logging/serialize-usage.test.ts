import assert from "node:assert/strict";
import test from "node:test";
import { DefaultLogRedactor } from "./serialize.js";
test("redaction keeps finite usage counters and missing values while protecting credentials", () => {
  const output = new DefaultLogRedactor().redact({
    inputTokens: 17,
    outputTokens: 0,
    totalTokens: undefined,
    reasoningTokens: 3,
    accessToken: "fixture-secret",
    apiKey: "fixture-secret",
    input_tokens: 4,
    maxOutputTokens: "fixture-secret",
    output_tokens: Infinity,
  });
  assert.deepEqual(output, {
    inputTokens: 17,
    outputTokens: 0,
    totalTokens: undefined,
    reasoningTokens: 3,
    accessToken: "[Redacted]",
    apiKey: "[Redacted]",
    input_tokens: 4,
    maxOutputTokens: "[Redacted]",
    output_tokens: "[Redacted]",
  });
});

test("context and provider usage diagnostics keep only known finite numeric counters", () => {
  const counters = {
    usageInputTokens: 55951,
    usageCacheReadTokens: 123008,
    usageOutputTokens: 0,
    usageCacheWriteTokens: 0,
    usageReasoningTokens: 10,
    usageTotalTokens: 55961,
    protectedTokens: 32000,
    estimatedTokenCount: 60000,
    inputBudgetTokens: 179000,
    outputReserveTokens: 21000,
    providerBaseTokenCount: 55961,
    providerCacheReadTokens: 123008,
    providerCacheWriteTokens: 0,
    providerContextUsageTokenCount: 55961,
    providerIncrementalTokenCount: 25,
    providerOutputTokens: 10,
    postCompactTokenCount: 9000,
    truePostCompactTokenCount: 8000,
    preservedTokenCount: 5000,
    maxTokens: 25000,
    timeToFirstTokenMs: 1420,
    avgTimeToFirstTokenMs: 980,
    postMicrocompactTokenCount: 12000,
    reclaimableTokens: 4200,
    spentTokens: 31000,
    workingContextTokens: 180000,
    thresholdTokens: 150000,
    tokensSaved: 8500,
    prompt_tokens: 1024,
    completion_tokens: 512,
  };
  assert.deepEqual(new DefaultLogRedactor().redact(counters), counters);
  assert.deepEqual(
    new DefaultLogRedactor().redact({
      usageInputTokens: "credential",
      maxTokens: "secret",
      timeToFirstTokenMs: -5,
      protectedTokens: Infinity,
      providerBaseTokenCount: -1,
      arbitraryToken: 42,
      routeToken: 123,
      completionToken: "tok_abc",
      accessToken: "credential",
    }),
    {
      usageInputTokens: "[Redacted]",
      maxTokens: "[Redacted]",
      timeToFirstTokenMs: "[Redacted]",
      protectedTokens: "[Redacted]",
      providerBaseTokenCount: "[Redacted]",
      arbitraryToken: "[Redacted]",
      routeToken: "[Redacted]",
      completionToken: "[Redacted]",
      accessToken: "[Redacted]",
    },
  );
});
