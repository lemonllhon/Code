import assert from "node:assert/strict";
import test from "node:test";
import { errorAttributionSchema } from "@lcode/shared/lcode-protocol-v4";
import { projectExecutionErrorPayload } from "./error-payload.js";
import { executionFailureLogFields } from "./execution-failure-log.js";

test("SR-06 route state and retry exhaustion survive Core projection and strict protocol validation", () => {
  const routing = {
    code: "route-cooling",
    scope: "model",
    phase: "admission",
    dispatch: "unsent",
    recoveryState: "uncertain",
  };
  const error = Object.assign(new Error("Connection routing: route-cooling"), {
    context: {
      source: "runtime",
      reason: "route_cooling",
      routing,
      retryDisposition: "exhausted",
      retryBudgetExhausted: true,
      retryable: true,
    },
  });
  const projected = projectExecutionErrorPayload(error);
  const parsed = errorAttributionSchema.parse(projected.attribution);
  assert.deepEqual(parsed.routing, routing);
  assert.equal(parsed.retryDisposition, "exhausted");
  assert.equal(parsed.retryBudgetExhausted, true);
  assert.equal(parsed.source, "runtime");
  assert.equal(
    errorAttributionSchema.safeParse({ routing: { ...routing, apiKey: "synthetic" } }).success,
    false,
  );
});

test("speedFailure attribution survives Core projection and strict protocol validation", () => {
  const speedFailure = {
    requestedSpeed: "fast",
    suggestedSpeed: "default",
    cause: "interrupted",
  } as const;
  const error = Object.assign(new Error("Stream interrupted"), {
    context: {
      source: "network",
      reason: "stream_idle_timeout",
      speedFailure,
    },
  });
  const projected = projectExecutionErrorPayload(error);
  const parsed = errorAttributionSchema.parse(projected.attribution);
  assert.deepEqual(parsed.speedFailure, speedFailure);
  assert.equal(
    errorAttributionSchema.safeParse({
      speedFailure: { ...speedFailure, extra: "untrusted" },
    }).success,
    false,
  );
});

test("only validated reasoning failure facts survive Core projection", () => {
  const fact = { requestedLevel: "high", field: "output_config.effort" };
  for (const reasoningFailure of [fact, { ...fact, raw: "invalid" }]) {
    const error = Object.assign(new Error("rejected"), {
      context: { source: "provider", reason: "invalid_request", reasoningFailure },
    });
    assert.deepEqual(
      projectExecutionErrorPayload(error).attribution?.reasoningFailure,
      reasoningFailure === fact ? fact : undefined,
    );
  }
});

test("machine-readable providerErrorCode survives Core projection and executionFailureLogFields", () => {
  const error = Object.assign(
    new Error("WorkBuddy: Invalid request parameters (HTTP 400, code 11133)"),
    {
      context: {
        source: "provider",
        reason: "invalid_request",
        statusCode: 400,
        providerCode: "invalid_request_error",
        retryable: false,
      },
    },
  );
  const projected = projectExecutionErrorPayload(error);
  const parsed = errorAttributionSchema.parse(projected.attribution);
  assert.equal(parsed.providerErrorCode, "invalid_request_error");
  assert.equal(projected.message, "WorkBuddy: Invalid request parameters (HTTP 400, code 11133)");
  assert.deepEqual(executionFailureLogFields({ attribution: parsed }), {
    reason: "invalid_request",
    statusCode: 400,
    retryable: false,
    providerErrorCode: "invalid_request_error",
  });
  assert.equal(
    executionFailureLogFields({
      attribution: { reason: "invalid_request", providerErrorCode: "unsafe free text!" },
    }).providerErrorCode,
    undefined,
  );
});
