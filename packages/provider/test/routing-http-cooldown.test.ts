import assert from "node:assert/strict";
import test from "node:test";
import { RoutingRecovery, type RoutingRecoveryEntry } from "../src/routing/recovery.js";

const keys = ["provider"];
const long429 = { statusCode: 429, retryAfterMs: 86_400_000 };

test("unknown 429 uses one probe per deadline, persists backoff and resets on confirmed success", () => {
  let state: Record<string, RoutingRecoveryEntry> = {};
  let now = 100;
  for (const [i, delay] of [30, 60, 120, 240, 300, 300].entries()) {
    const owner = new RoutingRecovery(state);
    const lease = owner.reserve(keys, String(i), now);
    owner.dispatch(lease, now);
    if (i) assert.throws(() => owner.reserve(keys, "concurrent", now), /route-cooling/);
    owner.failHttp(lease, keys, now, long429);
    owner.failHttp(lease, keys, now + 1, long429);
    owner.finish(lease, "failed", now + 2);
    now += delay * 1000;
    assert.equal(owner.retryAt(keys), now);
    assert.equal(owner.recoveryHint("provider"), undefined);
    assert.equal(owner.recover("provider", state.provider!.recoveryHint!), false);
    assert.throws(() => owner.reserve(keys, "early", now - 1), /route-cooling/);
    assert.equal(owner.available(["another"], now - 1), true);
    state = JSON.parse(JSON.stringify(state));
  }
  const owner = new RoutingRecovery(state);
  const probe = owner.reserve(keys, "probe", now);
  owner.dispatch(probe, now);
  owner.finish(probe, "unknown", now);
  assert.equal(owner.available(keys, now), false);
  owner.observe(probe, "success", now);
  const fresh = owner.reserve(keys, "fresh", now);
  owner.dispatch(fresh, now);
  owner.failHttp(fresh, keys, now, long429);
  assert.equal(owner.retryAt(keys), now + 30_000);
});

test("concurrent 429s share one backoff step and late failure cannot poison a newer probe", () => {
  const owner = new RoutingRecovery();
  const [a, b, late] = ["a", "b", "late"].map((token) => {
    const lease = owner.reserve(keys, token, 0);
    owner.dispatch(lease, 0);
    return lease;
  });
  owner.failHttp(a!, keys, 0, long429);
  owner.failHttp(b!, keys, 100, long429);
  assert.equal(owner.retryAt(keys), 30_100);
  const cancelled = owner.reserve(keys, "not-sent", 30_100);
  owner.cancel(cancelled);
  const probe = owner.reserve(keys, "sent", 30_100);
  owner.dispatch(probe, 30_100);
  owner.failHttp(late!, keys, 30_101, { ...long429, rateLimitScope: "provider" });
  owner.failHttp(probe, keys, 30_102, long429);
  assert.equal(owner.retryAt(keys), 90_102);
});

test("short limits, explicit scopes, quota facts and non-429 errors keep their deadlines", () => {
  for (const [feedback, expected] of [
    [{ statusCode: 429 }, 1000],
    [{ statusCode: 429, retryAfterMs: 2000 }, 2000],
    [{ statusCode: 429, retryAfterMs: 0 }, 0],
    [{ ...long429, quotaResetAt: long429.retryAfterMs }, long429.retryAfterMs],
    [{ ...long429, quotaExhausted: true }, long429.retryAfterMs],
    [{ ...long429, statusCode: 503 }, long429.retryAfterMs],
    ...["key", "pool", "shared", "model", "provider"].map(
      (rateLimitScope) => [{ ...long429, rateLimitScope }, long429.retryAfterMs] as const,
    ),
  ] as const) {
    const owner = new RoutingRecovery();
    const lease = owner.reserve(keys, "first", 0);
    owner.dispatch(lease, 0);
    owner.failHttp(lease, keys, 0, feedback);
    assert.equal(owner.retryAt(keys), expected);
  }
});

test("unattributed old provider deadlines and uncertain dispatches survive reopening", () => {
  const state = {
    provider: { phase: "cooling" as const, revision: 1, retryAt: 86_400_000 },
    unknown: { phase: "uncertain" as const, revision: 1, retryAt: 0, dispatched: true },
  };
  const owner = new RoutingRecovery(state);
  assert.throws(() => owner.reserve(keys, "early", 30_000), /route-cooling/);
  assert.throws(() => owner.reserve(["unknown"], "late", 90_000_000), /route-cooling/);
});
