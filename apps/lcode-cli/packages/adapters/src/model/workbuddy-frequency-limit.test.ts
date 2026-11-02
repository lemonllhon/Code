import assert from "node:assert/strict";
import test from "node:test";
import { classifyModelFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";

test("WorkBuddy 6004 is terminal independently of message language and retry-after", () => {
  for (const providerMessage of ["fixture long-period quota", "合成的周期限额"]) {
    const failure = classifyModelFailure(
      new ProviderBusinessError({
        providerId: "oauth:workbuddy-ai",
        providerKind: "openai-compatible",
        providerCode: 6004,
        providerMessage,
        statusCode: 429,
        responseHeaders: { "retry-after": "1" },
      }),
    );
    assert.equal(failure.reason, "rate_limited");
    assert.equal(failure.retryable, false);
  }
});

test("unknown providers with the same numeric code and ordinary 429 keep bounded transient retries", () => {
  for (const input of [
    new ProviderBusinessError({
      providerId: "fixture-other",
      providerKind: "openai-compatible",
      providerCode: 6004,
      providerMessage: "fixture",
      statusCode: 429,
    }),
    Object.assign(new Error("fixture"), { statusCode: 429 }),
  ])
    assert.equal(classifyModelFailure(input).retryable, true);
});
