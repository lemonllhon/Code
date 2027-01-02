import assert from "node:assert/strict";
import test from "node:test";
import { routingFailure } from "./routing-feedback.js";

test("stream-only 429 feedback preserves absolute resets without promoting ordinary Retry-After", () => {
  const headers = { "retry-after": "437907" };
  assert.equal(routingFailure(429, headers).rateLimitScope, undefined);
  const reset = { "x-lcode-quota-reset-at": String(Date.now() + 7_200_000) };
  const usage = routingFailure(429, reset);
  assert.equal(usage.rateLimitScope, "provider");
  assert.ok(usage.retryAfterMs! > 7_000_000);
  assert.equal(
    routingFailure(429, { ...reset, "x-lcode-rate-limit-scope": "KeY" }).rateLimitScope,
    "key",
  );
  assert.equal(routingFailure(429, { "x-lcode-quota-reset-at": "1" }).rateLimitScope, undefined);
  assert.equal(routingFailure(503, reset).rateLimitScope, undefined);
});
