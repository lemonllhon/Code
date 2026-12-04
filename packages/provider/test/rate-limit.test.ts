import assert from "node:assert/strict";
import test from "node:test";
import {
  parseRateLimitResetAt,
  readRateLimitHint,
  readRateLimitQuotaWindows,
  RateLimitWindow,
} from "../src/rate-limit.js";

test("only explicit Key scope isolates a Key; durations reject malformed and clamp excessive hints", () => {
  const now = Date.UTC(2026, 9, 13);
  assert.deepEqual(
    readRateLimitHint(new Headers({ "x-lcode-rate-limit-scope": "key", "retry-after": "2" }), now),
    { scope: "key", delayMs: 2000 },
  );
  assert.equal(
    readRateLimitHint(new Headers({ "retry-after": new Date(now + 4000).toUTCString() }), now)
      .delayMs,
    4000,
  );
  for (const scope of ["team", "organization", "unknown", ""])
    assert.equal(
      readRateLimitHint(new Headers({ "x-lcode-rate-limit-scope": scope })).scope,
      "provider",
    );
  for (const value of ["-1", "NaN", "Infinity", "2x", ""])
    assert.equal(readRateLimitHint(new Headers({ "retry-after-ms": value }), now).delayMs, 1000);
  assert.equal(readRateLimitHint(new Headers({ "retry-after-ms": "9999999" })).delayMs, 9999999);
});

test("common deadlines only extend; cancellation and owner disposal stop waiting", async () => {
  let now = 100;
  const window = new RateLimitWindow(() => now);
  window.extend(400);
  now = 200;
  window.extend(50);
  assert.equal(window.remainingMs(), 300);
  const controller = new AbortController();
  const waiting = window.wait(controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  const closing = window.wait();
  window.dispose();
  await assert.rejects(closing, { name: "AbortError" });
});

test("parseRateLimitResetAt parses OpenAI Go durations, numeric epochs, ISO, and HTTP dates", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  assert.equal(parseRateLimitResetAt("500ms", now), now + 500);
  assert.equal(parseRateLimitResetAt("1s", now), now + 1000);
  assert.equal(parseRateLimitResetAt("6m0s", now), now + 360_000);
  assert.equal(parseRateLimitResetAt("1h2m3s", now), now + 3_723_000);
  assert.equal(parseRateLimitResetAt("2d3h", now), now + (2 * 86400 + 3 * 3600) * 1000);
  assert.equal(parseRateLimitResetAt("45", now), now + 45_000);
  assert.equal(parseRateLimitResetAt("1800000000", now), 1_800_000_000_000);
  assert.equal(parseRateLimitResetAt("1800000000123", now), 1_800_000_000_123);
  assert.equal(
    parseRateLimitResetAt("2026-12-04T12:05:00Z", now),
    Date.parse("2026-12-04T12:05:00Z"),
  );
  assert.equal(
    parseRateLimitResetAt("Fri, 04 Dec 2026 12:05:00 GMT", now),
    Date.parse("2026-12-04T12:05:00Z"),
  );
  assert.equal(parseRateLimitResetAt("not-a-reset", now), undefined);
  assert.equal(parseRateLimitResetAt("", now), undefined);
});

test("readRateLimitQuotaWindows parses both OpenAI and Anthropic rate-limit header families", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  let rev = 0;
  const openai = readRateLimitQuotaWindows(
    new Headers({
      "x-ratelimit-limit-requests": "500",
      "x-ratelimit-remaining-requests": "420",
      "x-ratelimit-reset-requests": "12s",
      "x-ratelimit-limit-tokens": "100000",
      "x-ratelimit-remaining-tokens": "80000",
      "x-ratelimit-reset-tokens": "1m30s",
    }),
    now,
    () => ++rev,
  );
  assert.equal(openai.length, 2);
  assert.equal(openai[0]!.resourceId, "requests");
  assert.equal(openai[0]!.resetAt, now + 12_000);
  assert.equal(openai[1]!.resourceId, "tokens");
  assert.equal(openai[1]!.resetAt, now + 90_000);

  const anthropic = readRateLimitQuotaWindows(
    new Headers({
      "anthropic-ratelimit-requests-limit": "100",
      "anthropic-ratelimit-requests-remaining": "75",
      "anthropic-ratelimit-requests-reset": "2026-12-04T12:01:00Z",
      "anthropic-ratelimit-tokens-limit": "80000",
      "anthropic-ratelimit-tokens-remaining": "40000",
      "anthropic-ratelimit-tokens-reset": "2026-12-04T12:01:00Z",
      "anthropic-ratelimit-input-tokens-limit": "60000",
      "anthropic-ratelimit-input-tokens-remaining": "30000",
      "anthropic-ratelimit-input-tokens-reset": "2026-12-04T12:01:00Z",
      "anthropic-ratelimit-output-tokens-limit": "20000",
      "anthropic-ratelimit-output-tokens-remaining": "10000",
      "anthropic-ratelimit-output-tokens-reset": "2026-12-04T12:01:00Z",
    }),
    now,
    () => ++rev,
  );
  assert.deepEqual(
    anthropic.map((w) => [w.resourceId, w.unit, w.remaining, w.limit, w.resetAt]),
    [
      ["anthropic-requests", "requests", 75, 100, Date.parse("2026-12-04T12:01:00Z")],
      ["anthropic-tokens", "tokens", 40000, 80000, Date.parse("2026-12-04T12:01:00Z")],
      ["anthropic-input-tokens", "input_tokens", 30000, 60000, Date.parse("2026-12-04T12:01:00Z")],
      [
        "anthropic-output-tokens",
        "output_tokens",
        10000,
        20000,
        Date.parse("2026-12-04T12:01:00Z"),
      ],
    ],
  );
});
