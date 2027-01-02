import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { RateLimitWindow, type SharedQuotaInput } from "@lcode/provider";
import { ApiKeyPool } from "./api-key-pool.js";
import { ApiKeySharedQuotaClient } from "./api-key-shared-client.js";
import { FileSharedQuotaCoordinator } from "./api-key-shared-quota.js";
import {
  emptySharedQuotaState,
  mergeSharedWindows,
  poolRecoveryWindows,
} from "./api-key-shared-quota-state.js";

const quota = (revision: number, remaining: number, resourceId = "requests") => ({
  resourceId,
  instanceId: "period",
  revision,
  unit: "requests",
  limit: 100,
  remaining,
  kind: "budget" as const,
  quality: "fresh" as const,
  stableId: true,
});
async function fixture(t: TestContext, shared: boolean) {
  const directory = await mkdtemp(join(tmpdir(), "lcode-early-quota-"));
  let now = Date.now();
  const clock = () => now;
  const reopen = () => new FileSharedQuotaCoordinator(directory, { now: clock });
  const client = new ApiKeySharedQuotaClient(reopen());
  const keyId = "one";
  const pool = new ApiKeyPool(
    [{ id: keyId, apiKey: "fake", routing: { quotaPoolId: "team" } }],
    undefined,
    new RateLimitWindow(clock),
    shared ? { providerId: "fixture", client } : undefined,
    clock,
  );
  pool.configureRouting({ version: 1, strategy: "primary-backup" });
  t.after(async () => {
    pool.dispose();
    await client.drain();
    await rm(directory, { recursive: true, force: true });
  });
  let seq = 0;
  const request = () => {
    const id = "attempt-" + ++seq;
    return { attemptId: id, scopeKey: id, modelKey: "model", workUnits: 1, createdAt: ++now };
  };
  const acquire = () => pool.acquire(undefined, undefined, request());
  async function reject(status: number, scope: string) {
    const lease = await acquire();
    if (lease.admit) await lease.admit();
    lease.begin!();
    lease.observe(
      status,
      new Headers({ "x-lcode-rate-limit-scope": scope, "retry-after": "3600" }),
    );
    lease.observeUsage!({ outcome: "failed", statusCode: status });
    lease.end!(false);
    lease.release();
    await lease.flushRouting?.();
    now++;
  }
  const update = (revision: number, remaining: number) => {
    now++;
    pool.observeRoutingQuota({ keyId, windows: [quota(revision, remaining)] });
  };
  return {
    acquire,
    request,
    pool,
    client,
    reject,
    update,
    reopen,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

for (const scope of ["key", "provider"] as const)
  test(`unsent lease expiry retains healthy ${scope} revision for older dispatched attempts`, async (t) => {
    const f = await fixture(t, true);
    const owner = f.reopen();
    const reserve = () =>
      owner.reserve({
        providerId: "fixture",
        poolId: "team",
        keyId: "one",
        windows: [],
        request: f.request(),
      });
    const first = await reserve(),
      late = await reserve();
    await owner.dispatch(first);
    await owner.dispatch(late);
    await reserve();
    const denied = {
      outcome: "failed" as const,
      statusCode: 429,
      rateLimitScope: scope,
      retryAfterMs: 1000,
      keyWindows: [quota(1, 0)],
    };
    await owner.usage(first, {}, undefined, denied);
    await owner.finish(first);
    if (scope === "key") await owner.observePrivateQuota("fixture", "team", "one", [quota(2, 10)]);
    else {
      f.advance(1100);
      const probe = await reserve();
      await owner.dispatch(probe);
      await owner.usage(probe, {}, undefined, { outcome: "success" });
      await owner.finish(probe);
    }
    f.advance(31000);
    await owner.usage(late, {}, undefined, denied);
    await owner.finish(late);
    await owner.cancel(await reserve());
  });

for (const shared of [false, true]) {
  test(`duplicate resource IDs reject the whole quota observation, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    await f.reject(429, "key");
    f.update(1, 0);
    assert.throws(
      () => f.pool.observeRoutingQuota({ keyId: "one", windows: [quota(2, 10), quota(2, 0)] }),
      /Duplicate quota resource/,
    );
    await assert.rejects(f.acquire(), /quota-exhausted|route-cooling/);
    f.update(2, 10);
    const next = await f.acquire();
    next.release();
    await next.flushRouting?.();
  });
  const header = (remaining: number) =>
    new Headers({
      "x-lcode-rate-limit-scope": "key",
      "x-ratelimit-remaining-requests": String(remaining),
      "x-ratelimit-limit-requests": "100",
      "retry-after": "3600",
    });
  test(`quota error with a spent header recovers on a newer reading, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    const lease = await f.acquire();
    if (lease.admit) await lease.admit();
    lease.begin!();
    lease.observe(403, header(0), { quotaExhausted: true });
    lease.observeUsage!({ outcome: "failed", statusCode: 403 });
    lease.end!(false);
    lease.release();
    await lease.flushRouting?.();
    f.update(2, 100);
    const next = await f.acquire();
    next.release();
    await next.flushRouting?.();
  });
  test(`late healthy headers cannot unlock a subsequent quota failure, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    const earlier = await f.acquire();
    if (earlier.admit) await earlier.admit();
    earlier.begin!();
    const later = await f.acquire();
    if (later.admit) await later.admit();
    later.begin!();
    later.observe(429, header(0));
    later.observeUsage!({ outcome: "failed", statusCode: 429 });
    later.end!(false);
    later.release();
    await later.flushRouting?.();
    earlier.observe(200, header(100));
    earlier.observeUsage!({ outcome: "success" });
    earlier.end!(true);
    earlier.release();
    await earlier.flushRouting?.();
    await assert.rejects(f.acquire(), /route-cooling/);
    f.pool.observeRoutingQuota({ keyId: "one", windows: [quota(1, 3, "other")] });
    await assert.rejects(f.acquire(), /route-cooling/);
    f.update(3, 100);
    const next = await f.acquire();
    next.release();
    await next.flushRouting?.();
  });
  test(`a reset to full requires the same limit, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    f.update(1, 40);
    await f.reject(429, "key");
    f.update(2, 56);
    await assert.rejects(f.acquire(), /route-cooling/);
    f.update(3, 100);
    const next = await f.acquire();
    next.release();
    await next.flushRouting?.();
  });
  for (const status of [402, 429])
    test(`API Key ${status} recovers only after its own confirmed quota reset, shared=${shared}`, async (t) => {
      const f = await fixture(t, shared);
      await f.reject(status, "key");
      f.pool.observeRoutingQuota({ poolId: "team", windows: [quota(1, 0)] });
      f.pool.observeRoutingQuota({ poolId: "team", windows: [quota(2, 100)] });
      await assert.rejects(f.acquire(), /route-cooling/);
      f.update(1, 0);
      f.update(1, 100);
      await assert.rejects(f.acquire(), /quota-exhausted|route-cooling/);
      f.update(2, 100);
      const next = await f.acquire();
      next.release();
      await next.flushRouting?.();
    });
  test(`API Key headroom cannot override provider throttling, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    await f.reject(429, "provider");
    f.update(1, 0);
    f.update(2, 100);
    await assert.rejects(f.acquire(), /route-cooling/);
  });
}

test("file owner rejects duplicate resources prior to any ledger updates", async (t) => {
  const f = await fixture(t, true);
  const owner = f.reopen();
  const windows = [quota(2, 10), quota(2, 0)];
  await assert.rejects(
    async () => owner.observe("fixture", "team", windows),
    /Duplicate quota resource/,
  );
  await assert.rejects(
    async () => owner.observePrivateQuota("fixture", "team", "one", windows),
    /Duplicate quota resource/,
  );
  await assert.rejects(
    async () =>
      owner.reserve({
        providerId: "fixture",
        poolId: "team",
        keyId: "one",
        request: f.request(),
        windows: [],
        modelWindows: windows,
      }),
    /Duplicate quota resource/,
  );
  const view = await owner.inspect("fixture", "team");
  assert.equal(view.resourceCount, 0);
  assert.equal(view.sequence, 0);
});

test("shared pool recovery still requires coverage of the spent quota", async (t) => {
  const f = await fixture(t, true);
  await f.reject(429, "pool");
  const update = (revision: number, remaining: number, coverage?: number) =>
    f.pool.observeSharedQuota({ poolId: "team", windows: [quota(revision, remaining)] }, coverage);
  await update(1, 0);
  await update(2, 100);
  await assert.rejects(f.acquire(), /quota-exhausted|route-cooling/);
  await update(3, 100, 1);
  const next = await f.acquire();
  next.release();
  await next.flushRouting?.();
});

test("a fresh unrelated pool reading cannot endorse late prior-period traffic", async (t) => {
  const f = await fixture(t, true);
  const owner = f.reopen();
  const request = (): SharedQuotaInput => ({
    providerId: "fixture",
    poolId: "team",
    keyId: "one",
    request: f.request(),
    windows: [],
  });
  const first = await owner.reserve(request());
  await owner.dispatch(first);
  const future = Date.now() + 86400000;
  const period = (revision: number, remaining: number, instanceId: string, resetAt: number) => ({
    ...quota(revision, remaining, "week"),
    instanceId,
    resetAt,
    resetMode: "fixed" as const,
  });
  await owner.observe("fixture", "team", [period(1, 0, "last", future)]);
  await owner.usage(first, {}, undefined, {
    outcome: "failed",
    statusCode: 429,
    rateLimitScope: "pool",
    retryAfterMs: 3600000,
  });
  await owner.finish(first);
  await owner.observe("fixture", "team", [period(2, 10, "new", future + 1000)], undefined, 0);
  await assert.rejects(owner.reserve(request()), /route-cooling/);
  await owner.observe("fixture", "team", [quota(1, 3, "other")], undefined, f.request().createdAt);
  await assert.rejects(owner.reserve(request()), /route-cooling/);
  await owner.observe(
    "fixture",
    "team",
    [period(3, 10, "new", future + 1000)],
    undefined,
    f.request().createdAt,
  );
  await owner.cancel(await owner.reserve(request()));
});

test("a snapshot with coverage cannot retire debits for an omitted pool window", async (t) => {
  const f = await fixture(t, true);
  const refresh = (window: ReturnType<typeof quota>, seq?: number) =>
    f.pool.observeSharedQuota({ poolId: "team", windows: [window] }, seq);
  await refresh(quota(1, 10, "week"));
  await f.reject(429, "pool");
  await refresh(quota(2, 3, "other"), 1);
  const view = await f.reopen().inspect("fixture", "team");
  const week = view.resources.find((r) => r.resourceId.includes("week"))!;
  assert.equal(week.coveredThroughSeq, 0);
  assert.equal(week.held, 1);
});

test("same-period percent usage cannot roll back without a newer coverage watermark", () => {
  const state = emptySharedQuotaState();
  state.sequence = 5;
  const pct = (revision: number, usedPercent: number) => ({
    ...quota(revision, 0),
    remaining: undefined,
    usedPercent,
  });
  mergeSharedWindows(state, [pct(1, 100)]);
  mergeSharedWindows(state, [pct(2, 2)]);
  assert.equal(poolRecoveryWindows(state)[0]?.usedPercent, 100);
  mergeSharedWindows(state, [pct(3, 2)], 5);
  assert.equal(poolRecoveryWindows(state)[0]?.usedPercent, 2);
});

test("reopened owner matches only private model windows and never books them as shared", async (t) => {
  const f = await fixture(t, true);
  const request = (extra: Partial<SharedQuotaInput> = {}): SharedQuotaInput => ({
    providerId: "fixture",
    poolId: "team",
    keyId: "one",
    windows: [],
    request: f.request(),
    ...extra,
  });
  const owner = f.reopen();
  const first = await owner.reserve(request());
  await owner.dispatch(first);
  await owner.usage(first, {}, undefined, {
    outcome: "failed",
    statusCode: 429,
    rateLimitScope: "model",
    retryAfterMs: 3600000,
    modelWindows: [quota(1, 0)],
  });
  await owner.finish(first);
  const cold = f.reopen();
  await assert.rejects(cold.reserve(request({ keyWindows: [quota(2, 100)] })), /route-cooling/);
  const next = await cold.reserve(request({ modelWindows: [quota(2, 100)] }));
  assert.equal((await cold.inspect("fixture", "team")).resourceCount, 0);
  await cold.cancel(next);
});
