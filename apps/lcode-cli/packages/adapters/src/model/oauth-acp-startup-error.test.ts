import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";

for (const [providerCode, statusCode, reason, retryable] of [
  ["OAUTH_AGY_ACP_START_TIMEOUT", 504, "timeout", true],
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

test("untyped gateway 502 remains a server failure", () => {
  assert.equal(classifyModelFailure({ statusCode: 502 }).reason, "server_error");
});
