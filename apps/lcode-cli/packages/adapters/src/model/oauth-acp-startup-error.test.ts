import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";

for (const [providerCode, statusCode, reason, retryable] of [
  ["OAUTH_AGY_ACP_START_TIMEOUT", 504, "timeout", true],
  ["OAUTH_AGY_TURN_OUTPUT_TIMEOUT", 504, "timeout", true],
  ["OAUTH_AGY_ACP_PROCESS_EXITED", 502, "network_error", true],
  ["OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE", 409, "invalid_request", false],
] as const) {
  test(`${providerCode} preserves local startup diagnosis through provider, SDK and HTTP-body errors`, () => {
    const message = `${providerCode}: stage=initialize; process=started; stderr=empty. Check provider proxy, network and CLI.`;
    const body = { error: { code: providerCode, type: "api_error", message } };
    const failures = [
      new ProviderBusinessError({
        providerId: "oauth:antigravity-cli",
        providerKind: "anthropic",
        providerCode,
        providerMessage: message,
        statusCode,
      }),
      new APICallError({
        message: "Internal Server Error",
        url: "http://127.0.0.1/fixture",
        requestBodyValues: {},
        statusCode,
        data: body,
      }),
      new APICallError({
        message: "Internal Server Error",
        url: "http://127.0.0.1/fixture",
        requestBodyValues: {},
        statusCode,
        responseBody: JSON.stringify(body),
      }),
    ];
    for (const error of failures) {
      const failure = classifyModelFailure(error);
      assert.equal(failure.reason, reason);
      assert.equal(failure.statusCode, statusCode);
      assert.equal(failure.retryable, retryable);
      assert.equal(failure.message, message);
      assert.deepEqual(inspectProviderFailure(error), {
        providerErrorCode: providerCode,
        providerErrorMessage: message,
        providerRequestId: undefined,
      });
    }
  });
}

test("OAUTH_AGY_TURN_OUTPUT_TIMEOUT SSE error chunk survives Zod-stripped error shape as retryable timeout", () => {
  // @ai-sdk/anthropic 的 SSE error chunk schema 仅保留 { type, message }；
  // agy 补丁将固定错误码写入 error.type，确保在无 statusCode/code 时仍识别为可重试 timeout。
  const sseErrorChunk = {
    type: "OAUTH_AGY_TURN_OUTPUT_TIMEOUT",
    message: "agy bridge: timed out reading agy output after 300000ms; stderr tail: (empty)",
  };
  const failure = classifyModelFailure(sseErrorChunk);
  assert.equal(failure.reason, "timeout");
  assert.equal(failure.retryable, true);
  assert.equal(failure.message, sseErrorChunk.message);
  assert.deepEqual(inspectProviderFailure(sseErrorChunk), {
    providerErrorCode: "OAUTH_AGY_TURN_OUTPUT_TIMEOUT",
    providerErrorMessage: sseErrorChunk.message,
    providerRequestId: undefined,
  });
});

test("untyped gateway 502 remains a server failure", () => {
  assert.equal(classifyModelFailure({ statusCode: 502 }).reason, "server_error");
});
