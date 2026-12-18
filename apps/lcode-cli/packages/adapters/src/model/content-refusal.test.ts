import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { readContentRefusalCode } from "@lcode/provider";
import { classifyModelFailure } from "./failure-classifier.js";
import {
  createProviderBusinessErrorFetch,
  readProviderBusinessFailureFromBody,
} from "./model-execution.js";

for (const code of [
  "content_filter",
  "content_policy_rejected",
  "content_policy_violation",
  "cyber_policy",
  "bio_policy",
])
  test(`structured ${code} is terminal in SDK HTTP, SSE and Responses failed objects`, async () => {
    for (const body of [
      { error: { code } },
      { code },
      {
        type: "response.failed",
        response: { status: "failed", error: { code, message: "fixture refusal" } },
      },
    ]) {
      assert.equal(readContentRefusalCode(body), code);
      assert.equal(readProviderBusinessFailureFromBody(body)?.statusCode, 400);
      for (const stream of [false, true]) {
        const fetcher = createProviderBusinessErrorFetch({
          providerId: "fixture",
          providerKind: "openai",
          fetch: async () =>
            stream
              ? new Response(`data: ${JSON.stringify(body)}\n\n`, {
                  headers: { "content-type": "text/event-stream" },
                })
              : Response.json(body, { status: 403 }),
        });
        let error: unknown;
        try {
          await (await fetcher("https://fixture.invalid", { method: "POST" })).text();
        } catch (failure) {
          error = failure;
        }
        assert.ok(error);
        const result = classifyModelFailure(error);
        assert.equal(result.retryable, false);
        assert.equal(result.reason, "invalid_request");
      }
    }
    assert.equal(readContentRefusalCode({ error: { message: code } }), undefined);
    assert.equal(readContentRefusalCode({ response: { output: [{ code }] } }), undefined);
  });

test("P03: CLI classifier treats HTTP 403 concurrency limit as retryable rate limit, not permanent AuthFailed", () => {
  const kimi403 = {
    error: {
      type: "access_terminated_error",
      message:
        "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
    },
  };
  const apiCallError = new APICallError({
    message: "Forbidden",
    url: "https://api.kimi.com/coding/v1/messages",
    requestBodyValues: {},
    statusCode: 403,
    responseBody: JSON.stringify(kimi403),
    isRetryable: false,
  });
  const classified = classifyModelFailure(apiCallError);
  assert.equal(classified.retryable, true);
  assert.equal(classified.reason, "rate_limited");
  assert.equal(classified.retryAfterMs, 5_000);

  // 普通 403 仍须保持不可重试 AuthFailed。
  const authApiCallError = new APICallError({
    message: "Forbidden",
    url: "https://api.kimi.com/coding/v1/messages",
    requestBodyValues: {},
    statusCode: 403,
    responseBody: JSON.stringify({
      error: { type: "authentication_error", message: "Forbidden" },
    }),
    isRetryable: false,
  });
  const authClassified = classifyModelFailure(authApiCallError);
  assert.equal(authClassified.retryable, false);
  assert.equal(authClassified.reason, "auth_failed");
});
