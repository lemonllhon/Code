import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "@ai-sdk/provider";
import { classifyModelFailure, isRetryableFailure } from "./failure-classifier.js";
import { ProviderBusinessError } from "./model-execution.js";
import { calculateRetryDelay } from "./runner-retry.js";
import { resolveAiSdkModelRetryOptions } from "./retry-policy.js";
import { resolveStreamFailureDecision } from "./runner-stream-failure-policy.js";
import { getHttpResponseStatus } from "./failure-inspection.js";

const overloaded = {
  code: "server_is_overloaded",
  type: "service_unavailable_error",
  message: "Synthetic server overload",
};

for (const [name, error] of [
  ["SSE parsed error", overloaded],
  [
    "message-only provider overload",
    new ProviderBusinessError({
      providerId: "fixture-oauth",
      providerKind: "openai",
      providerMessage: "Our servers are currently overloaded. Please try again later.",
      responseStatus: 200,
    }),
  ],
  [
    "SDK successful HTTP response wrapper",
    new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/responses",
      requestBodyValues: {},
      statusCode: 200,
      data: { error: overloaded },
    }),
  ],
  [
    "provider wrapper",
    new ProviderBusinessError({
      providerId: "fixture-oauth",
      providerKind: "openai",
      providerCode: overloaded.code,
      providerMessage: overloaded.message,
      responseStatus: 200,
      statusCode: 200,
    }),
  ],
] as const) {
  test(`E01/E02 ${name} classifies overload without replaying committed output`, () => {
    const failure = classifyModelFailure(error);
    assert.equal(failure.reason, "provider_overloaded");
    assert.equal(failure.retryable, true);
    assert.equal(failure.retryReason, "provider_overloaded");
    assert.equal(isRetryableFailure(failure), true);
    for (const committed of [false, true]) {
      assert.equal(
        resolveStreamFailureDecision({
          attempt: 1,
          maxAttempts: 11,
          emittedRetryBoundaryEvent: committed,
          error,
          failure,
          responseHeaders: {},
        }).canRetry,
        !committed,
      );
    }
    if (name !== "SSE parsed error") assert.equal(getHttpResponseStatus(error), 200);
  });
}

test("E05 connection refusal retains the existing retry budget and delay sequence", () => {
  const failure = classifyModelFailure(
    Object.assign(new Error("Synthetic refusal"), { code: "ECONNREFUSED" }),
  );
  assert.equal(failure.reason, "network_error");
  assert.equal(failure.retryable, true);
  const retry = resolveAiSdkModelRetryOptions({ jitter: false }, {});
  assert.equal(retry.maxAttempts, 11);
  assert.deepEqual(
    Array.from({ length: 10 }, (_, i) => calculateRetryDelay(retry, i + 1)),
    [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000, 60000],
  );
});

test("a successful HTTP status does not hide an HTTP/2 peer disconnect", () => {
  const wrap = (cause: Error) =>
    new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/responses",
      requestBodyValues: {},
      statusCode: 200,
      cause,
    });
  const error = wrap(
    new TypeError("terminated", {
      cause: new Error("HTTP/2 peer closed the connection"),
    }),
  );
  const failure = classifyModelFailure(error);
  assert.equal(failure.reason, "network_error");
  assert.equal(failure.retryable, true);
  assert.equal(failure.statusCode, 200);
  for (const committed of [false, true]) {
    assert.equal(
      resolveStreamFailureDecision({
        attempt: 1,
        maxAttempts: 3,
        emittedRetryBoundaryEvent: committed,
        error,
        failure,
        responseHeaders: {},
      }).canRetry,
      !committed,
    );
  }
  assert.equal(classifyModelFailure(wrap(new TypeError("terminated"))).retryable, false);
  assert.equal(classifyModelFailure(error, AbortSignal.abort()).reason, "cancelled");
});

test("Node HTTP/2 resets inside successful SDK responses preserve the Runner/Core retry boundary", () => {
  const reset = Object.assign(new Error("synthetic reset"), { code: "ERR_HTTP2_STREAM_ERROR" });
  const wrap = (cause: unknown, statusCode = 200) =>
    new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/responses",
      requestBodyValues: {},
      statusCode,
      cause: new TypeError("terminated", { cause }),
    });
  for (const error of [reset, wrap(reset)]) {
    const failure = classifyModelFailure(error);
    assert.equal(failure.reason, "network_error");
    assert.equal(failure.retryable, true);
    assert.equal(failure.statusCode, error === reset ? undefined : 200);
    assert.equal(classifyModelFailure(error, AbortSignal.abort()).reason, "cancelled");
    for (const [attempt, committed, expected] of [
      [1, false, true],
      [1, true, false],
      [3, false, false],
    ] as const) {
      const decision = resolveStreamFailureDecision({
        attempt,
        maxAttempts: 3,
        emittedRetryBoundaryEvent: committed,
        error,
        failure,
        responseHeaders: {},
      });
      assert.equal(decision.canRetry, expected);
    }
  }
  assert.equal(classifyModelFailure(wrap(reset, 401)).reason, "auth_failed");
  assert.deepEqual(
    classifyModelFailure(wrap(reset, 409)),
    classifyModelFailure(wrap(undefined, 409)),
  );
  for (const cause of [
    new Error("Stream closed with error code NGHTTP2_INTERNAL_ERROR"),
    Object.assign(new Error("closed"), { code: "ERR_HTTP2_INVALID_STREAM" }),
    { code: "ERR_HTTP2_STREAM_ERROR" },
  ]) {
    assert.equal(classifyModelFailure(wrap(cause)).retryable, false);
  }
});

test("a premature transport EOF uses the network budget before visible output only", () => {
  const wrap = (cause: Error) =>
    new APICallError({
      message: "Failed to process successful response",
      url: "https://example.test/responses",
      requestBodyValues: {},
      statusCode: 200,
      cause,
    });
  const eof = new Error("unexpected EOF");
  for (const error of [eof, wrap(eof)]) {
    const failure = classifyModelFailure(error);
    assert.equal(failure.reason, "network_error");
    assert.equal(failure.retryable, true);
    assert.equal(classifyModelFailure(error, AbortSignal.abort()).reason, "cancelled");
    for (const committed of [false, true]) {
      assert.equal(
        resolveStreamFailureDecision({
          attempt: 1,
          maxAttempts: 3,
          emittedRetryBoundaryEvent: committed,
          error,
          failure,
          responseHeaders: {},
        }).canRetry,
        !committed,
      );
    }
  }
  for (const error of [
    new SyntaxError("unexpected EOF"),
    new SyntaxError("Unexpected end of JSON input"),
    new Error("Provider reported unexpected EOF while parsing input"),
  ]) {
    assert.equal(classifyModelFailure(wrap(error)).retryable, false);
  }
});
