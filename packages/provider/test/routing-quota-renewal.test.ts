import assert from "node:assert/strict";
import test from "node:test";
import * as routing from "../src/routing/index.js";
import type { RoutingWindow } from "../src/routing/index.js";

const key = "limited";
const window = (resourceId: string, revision: number, remaining: number): RoutingWindow => ({
  resourceId,
  instanceId: "cycle",
  revision,
  remaining,
  unit: "requests",
  resetAt: 500_000,
  quality: "fresh",
  kind: "budget",
});
function refused(windows: RoutingWindow[]) {
  const owner = new routing.RoutingRecovery();
  const permit = owner.reserve([key], "first", 1);
  owner.dispatch(permit, 1);
  owner.failHttp(
    permit,
    [key],
    10,
    { statusCode: 429, rateLimitScope: "key", retryAfterMs: 500_000 },
    routing.quotaRecoveryHint(windows, 10, "fixture-credit"),
  );
  owner.finish(permit, "failed", 11);
  return owner;
}

test("a new complete reading restores all exhausted windows before the original deadline", () => {
  const owner = refused([window("week", 1, 0), window("short", 1, 0)]);
  const week = window("week", 2, 30);
  const short = window("short", 2, 40);
  assert.equal(owner.observeQuotaRecovery("other", [week, short], 20, 19), false);
  assert.equal(owner.observeQuotaRecovery(key, [week, short], 20, 9), false);
  assert.equal(owner.observeQuotaRecovery(key, [week], 20, 19), false);
  assert.equal(owner.observeQuotaRecovery(key, [week, window("short", 2, 0)], 20, 19), false);
  assert.equal(owner.available([key], 20), false);
  assert.equal(
    owner.observeQuotaRecovery(key, [window("week", 3, 20), window("short", 3, 40)], 30, 29),
    true,
  );
  assert.equal(owner.available([key], 30), true);
});

test("old, incomplete, contradictory and unrelated quota responses never unlock a channel", () => {
  const next = window("week", 2, 40);
  for (const patch of [
    { resourceId: "different" },
    { revision: 1 },
    { revision: 0 },
    { remaining: 0 },
    { remaining: -1 },
    { remaining: NaN },
    { usedPercent: -1 },
    { usedPercent: 100 },
    { unit: "tokens" },
    { quality: "stale" },
    { quality: "partial" },
    { kind: "informational" },
    { stableId: false },
    { resetAt: 499_999 },
    { expiresAt: 12 },
    { resetAt: undefined },
  ] as const) {
    const owner = refused([window("week", 1, 0)]);
    assert.equal(owner.observeQuotaRecovery(key, [{ ...next, ...patch }], 20), false);
    assert.equal(owner.retryAt([key]), 500_010);
  }
});

test("a full refill between readings is evidence even if the exhausted reading was missed", () => {
  const prior = { ...window("week", 1, 40), limit: 100 };
  const next = { ...window("week", 2, 100), limit: 100 };
  for (const patch of [
    { remaining: 50 },
    { remaining: 40, limit: 40 },
    { revision: 1 },
    { remaining: 40, resetAt: 800_000 },
    { usedPercent: 50 },
  ]) {
    assert.equal(refused([prior]).observeQuotaRecovery(key, [{ ...next, ...patch }], 20), false);
  }
  assert.equal(refused([prior]).observeQuotaRecovery(key, [next], 20), true);
  const percent = { ...prior, remaining: undefined, limit: undefined, usedPercent: 58 };
  const full = { ...percent, revision: 2, usedPercent: 0 };
  assert.equal(refused([percent]).observeQuotaRecovery(key, [full], 20), true);
  const second = { ...percent, resourceId: "short" };
  assert.equal(refused([prior, second]).observeQuotaRecovery(key, [next, second], 20), false);
});

test("concurrent rejections of the same quota require a read after the last failure", () => {
  const owner = new routing.RoutingRecovery();
  const first = owner.reserve([key], "first", 0);
  const second = owner.reserve([key], "second", 1);
  const baseline = [window("week", 1, 0)];
  owner.fail(first, [key], 70_000, routing.quotaRecoveryHint(baseline, 10));
  owner.fail(second, [key], 50_000, routing.quotaRecoveryHint(baseline, 20));
  const current = [window("week", 2, 40)];
  assert.equal(owner.observeQuotaRecovery(key, current, 30, 18), false);
  assert.equal(owner.retryAt([key]), 70_000);
  assert.equal(owner.observeQuotaRecovery(key, current, 31, 21), true);
});

test("an invalid snapshot cannot drop a previously exhausted resource from the proof", () => {
  const invalid = { ...window("other", 1, 5), quality: "stale" as const };
  const owner = refused([window("week", 1, 0), invalid]);
  assert.equal(owner.observeQuotaRecovery(key, [window("day", 2, 0)], 20, 19), false);
  assert.equal(owner.observeQuotaRecovery(key, [window("day", 3, 5)], 30, 29), false);
  assert.equal(owner.available([key], 30), false);
});

test("a late read cannot roll back the latest observed quota even with a higher receipt revision", () => {
  const owner = refused([]);
  const empty = [window("week", 2, 0)];
  assert.equal(owner.observeQuotaRecovery(key, empty, 20, 19), false);
  assert.equal(owner.observeQuotaRecovery(key, empty, 24, 23), false);
  assert.equal(owner.observeQuotaRecovery(key, [window("week", 3, 5)], 30, 12), false);
  assert.equal(owner.observeQuotaRecovery(key, [window("week", 4, 5)], 35, 21), true);
});

test("when exhaustion is first observed after rejection it becomes the baseline, retaining driver proof", () => {
  for (const initial of [[], [window("week", 1, 40)]]) {
    const owner = refused(initial);
    assert.equal(owner.observeQuotaRecovery(key, [window("week", 2, 40)], 12), false);
    assert.equal(owner.observeQuotaRecovery(key, [window("week", 3, 0)], 13), false);
    assert.equal(routing.readQuotaRecoveryExtra(owner.recoveryHint(key)!), "fixture-credit");
    assert.equal(owner.observeQuotaRecovery(key, [window("week", 3, 50)], 14), false);
    assert.equal(owner.observeQuotaRecovery(key, [window("week", 4, 50)], 15), true);
  }
});

test("quota renewal cannot retire a dispatched probe or a mixed failure", () => {
  const owner = refused([window("week", 1, 0)]);
  const probe = owner.reserve([key], "probe", 500_010);
  owner.dispatch(probe, 500_010);
  const next = [{ ...window("week", 2, 40), resetAt: 900_000 }];
  assert.equal(owner.observeQuotaRecovery(key, next, 500_020), false);
  owner.finish(probe, "unknown", 500_021);
  assert.equal(owner.observeQuotaRecovery(key, next, 500_022), false);
  const other = new routing.RoutingRecovery();
  const a = other.reserve([key], "a", 0);
  const b = other.reserve([key], "b", 0);
  other.fail(a, [key], 80_000, routing.quotaRecoveryHint([window("week", 1, 0)], 1));
  other.fail(b, [key], 100_000);
  assert.equal(other.observeQuotaRecovery(key, next, 20), false);
  assert.equal(other.retryAt([key]), 100_000);
});
