import assert from "node:assert/strict";
import test from "node:test";
import { sessionErrorInfoSchema } from "./snapshot.js";
import { lcodeProtocolErrorDetailSchema } from "../lcode-protocol/index.js";

const attribution = {
  source: "runtime",
  reason: "route_cooling",
  retryable: true,
  routing: {
    code: "route-cooling",
    scope: "model",
    phase: "admission",
    dispatch: "unsent",
    recoveryState: "uncertain",
  },
  retryDisposition: "exhausted",
  retryBudgetExhausted: true,
};

test("SR-06 continuous error and replayable snapshot preserve the same routing facts through JSON", () => {
  const continuous = lcodeProtocolErrorDetailSchema.parse(
    JSON.parse(
      JSON.stringify({
        type: "ModelError",
        message: "Connection routing: route-cooling",
        attribution,
      }),
    ),
  );
  const snapshot = sessionErrorInfoSchema.parse(
    JSON.parse(
      JSON.stringify({
        code: "model_request_failed",
        message: continuous.message,
        recoverable: true,
        source: "runtime",
        at: Date.parse("2026-01-01T00:00:00.000Z"),
        attribution: continuous.attribution,
      }),
    ),
  );
  assert.deepEqual(snapshot.attribution, attribution);
  assert.deepEqual(continuous.attribution, attribution);
});

test("SR-06 old errors remain valid and untrusted recovery metadata cannot cross the protocol", () => {
  assert.ok(
    lcodeProtocolErrorDetailSchema.safeParse({ type: "ModelError", message: "old error" }).success,
  );
  for (const routing of [
    { ...attribution.routing, recoveryState: "healthy-from-client" },
    { ...attribution.routing, apiKey: "synthetic" },
    { ...attribution.routing, retryAt: -1 },
  ])
    assert.equal(
      lcodeProtocolErrorDetailSchema.safeParse({
        type: "ModelError",
        message: "bad error",
        attribution: { ...attribution, routing },
      }).success,
      false,
    );
});

test("speedFailure attribution round-trips on continuous and replayable error schemas and rejects untrusted values", () => {
  const speedFailure = {
    requestedSpeed: "priority" as const,
    suggestedSpeed: "default" as const,
    cause: "rejected" as const,
  };
  const continuous = lcodeProtocolErrorDetailSchema.parse(
    JSON.parse(
      JSON.stringify({
        type: "ModelError",
        message: "service_tier unsupported",
        attribution: { source: "provider", statusCode: 400, speedFailure },
      }),
    ),
  );
  const snapshot = sessionErrorInfoSchema.parse(
    JSON.parse(
      JSON.stringify({
        code: "model_request_failed",
        message: continuous.message,
        recoverable: false,
        source: "provider",
        at: Date.parse("2026-01-01T00:00:00.000Z"),
        attribution: continuous.attribution,
      }),
    ),
  );
  assert.deepEqual(continuous.attribution?.speedFailure, speedFailure);
  assert.deepEqual(snapshot.attribution?.speedFailure, speedFailure);
  assert.equal(
    lcodeProtocolErrorDetailSchema.safeParse({
      type: "ModelError",
      message: "bad",
      attribution: { speedFailure: { ...speedFailure, requestedSpeed: "arbitrary" } },
    }).success,
    false,
  );
});

test("reasoning rejection survives real-time and replay schemas with strict fields", () => {
  const reasoningFailure = { requestedLevel: "xhigh", field: "reasoning.effort" };
  const detail = lcodeProtocolErrorDetailSchema.parse({
    type: "ModelError",
    message: "rejected",
    attribution: { reasoningFailure },
  });
  const replay = sessionErrorInfoSchema.parse({
    code: "model_request_failed",
    message: detail.message,
    recoverable: false,
    source: "provider",
    at: 1,
    attribution: detail.attribution,
  });
  assert.deepEqual(replay.attribution?.reasoningFailure, reasoningFailure);
  for (const field of ["unknown", "apiKey"])
    assert.equal(
      lcodeProtocolErrorDetailSchema.safeParse({
        type: "ModelError",
        message: "bad",
        attribution: { reasoningFailure: { ...reasoningFailure, field } },
      }).success,
      false,
    );
});
