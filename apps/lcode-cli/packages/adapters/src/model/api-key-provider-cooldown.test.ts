import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { RateLimitWindow, RoutingError } from "@lcode/provider";
import { withApiKeyLease } from "./api-key-fetch.js";
import { ApiKeyPool, type ApiKeyLease } from "./api-key-pool.js";
import { ApiKeySharedQuotaClient } from "./api-key-shared-client.js";
import { FileSharedQuotaCoordinator } from "./api-key-shared-quota.js";

const keys = ["one", "two"].map((id) => ({
  id,
  apiKey: "synthetic-" + id,
  routing: { quotaPoolId: id },
}));

async function fixture(t: TestContext, shared: boolean) {
  let now = Date.now();
  const clock = () => now;
  const directory = shared ? await mkdtemp(join(tmpdir(), "lcode-429-")) : undefined;
  if (directory) t.after(() => rm(directory, { recursive: true, force: true }));
  const pools: ApiKeyPool[] = [];
  const create = () => {
    const pool = new ApiKeyPool(
      keys,
      undefined,
      new RateLimitWindow(clock),
      directory
        ? {
            providerId: "fixture",
            client: new ApiKeySharedQuotaClient(
              new FileSharedQuotaCoordinator(directory, { now: clock }),
            ),
          }
        : undefined,
      clock,
    );
    pool.configureRouting({ version: 1, strategy: "primary-backup" });
    pools.push(pool);
    return pool;
  };
  t.after(() => pools.forEach((pool) => pool.dispose()));
  const local = shared ? undefined : create();
  let sequence = 0;
  return {
    clock,
    advance(ms: number) {
      now += ms;
    },
    // 共享模式每次创建全新 owner，验证恢复许可和退避档位确实写入文件。
    acquire(modelKey = "model") {
      const attemptId = "attempt-" + ++sequence;
      return (local ?? create()).acquire(undefined, undefined, {
        attemptId,
        scopeKey: attemptId,
        turnId: attemptId,
        modelKey,
        workUnits: 1,
      });
    },
  };
}

async function limited(lease: ApiKeyLease, headers: Record<string, string> = {}, kind = "openai") {
  const response = await withApiKeyLease(
    async () =>
      Response.json(
        {
          error: {
            type: "usage_limit_reached",
            limit_window_minutes: 10080,
            resets_at: Math.floor(Date.now() / 1000) + 437907,
          },
        },
        { status: 429, headers: { "retry-after": "437907", ...headers } },
      ),
    lease,
    kind,
  )("https://fixture.invalid/v1");
  await response.text();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), headers["retry-after"] ?? "437907");
  // Runner 有时只回写 HTTP 结果，没有原作用域，不能把单个请求或模型的限制扩大为整个渠道。
  lease.observe(429, new Headers());
  lease.observeUsage!({ outcome: "failed", statusCode: 429, retryAfterMs: 86_400_000 });
  lease.release();
  await lease.flushRouting?.();
}

function blocked(retryAt?: number) {
  return (error: unknown) => {
    assert.ok(error instanceof RoutingError);
    assert.equal(error.code, "route-cooling");
    assert.equal(error.details.scope, "provider");
    assert.equal(error.details.retryAt, retryAt);
    return true;
  };
}

for (const shared of [false, true]) {
  test(`unscoped long 429 grants one probe, backs off and resets after success, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    await limited(await f.acquire());
    await assert.rejects(f.acquire("other"), blocked(f.clock() + 30_000));
    f.advance(30_000);
    const probe = await f.acquire();
    await assert.rejects(f.acquire("other"), blocked());
    await limited(probe, {}, "anthropic");
    await assert.rejects(f.acquire(), blocked(f.clock() + 60_000));
    f.advance(60_000);
    const success = await f.acquire();
    if (success.admit) assert.equal(await success.admit(), true);
    assert.equal(success.begin!(), true);
    success.end!(true);
    await success.flushRouting?.();
    await assert.rejects(f.acquire(), blocked());
    success.observeUsage!({ outcome: "success" });
    success.release();
    await success.flushRouting?.();
    await limited(await f.acquire(), {}, "openai-compatible");
    await assert.rejects(f.acquire(), blocked(f.clock() + 30_000));
  });

  test(`explicit provider 429 retains its full delay, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    await limited(await f.acquire(), { "x-lcode-rate-limit-scope": "provider" });
    await assert.rejects(f.acquire(), blocked(f.clock() + 86_400_000));
  });

  test(`request-scoped 429 never locks the channel on repeated feedback, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    const request = await f.acquire();
    if (request.admit) assert.equal(await request.admit(), true);
    assert.equal(request.begin!(), true);
    request.observe(429, new Headers({ "x-lcode-rate-limit-scope": "request" }));
    request.observe(429, new Headers());
    request.observeUsage!({ outcome: "failed", statusCode: 429 });
    request.end!(false);
    request.release();
    await request.flushRouting?.();
    const next = await f.acquire();
    assert.equal(next.key.id, "one");
    next.release();
    await next.flushRouting?.();
  });

  test(`an absolute reset with no explicit scope retains the quota deadline, shared=${shared}`, async (t) => {
    const f = await fixture(t, shared);
    const resetAt = f.clock() + 9 * 86_400_000;
    await limited(await f.acquire(), { "x-lcode-quota-reset-at": String(resetAt) });
    await assert.rejects(f.acquire(), (error: unknown) => {
      assert.ok(error instanceof RoutingError && error.code === "route-cooling");
      // 共享客户端读取响应头时使用真实墙钟，文件 owner 使用测试时钟。
      assert.ok(error.details.retryAt! > f.clock() + 8 * 86_400_000);
      return true;
    });
  });
}

for (const scope of ["key", "pool", "model", "shared"])
  test(`physical 429 scope ${scope} survives unscoped final feedback across owners`, async (t) => {
    const f = await fixture(t, true);
    await limited(await f.acquire(), { "x-lcode-rate-limit-scope": scope });
    const next = await f.acquire();
    assert.equal(next.key.id, "two");
    next.release();
    await next.flushRouting!();
  });

test("inferred quota pool survives duplicate provider scope on the normalized 429", async (t) => {
  const f = await fixture(t, true);
  const request = await f.acquire();
  assert.equal(await request.admit!(), true);
  assert.equal(request.begin!(), true);
  request.observe(429, new Headers({ "retry-after": "7200" }), { quotaExhausted: true });
  request.observe(429, new Headers({ "x-lcode-rate-limit-scope": "provider" }));
  request.observeUsage!({ outcome: "failed", statusCode: 429, rateLimitScope: "provider" });
  request.end!(false);
  request.release();
  await request.flushRouting!();
  const next = await f.acquire();
  assert.equal(next.key.id, "two");
  next.release();
  await next.flushRouting!();
});

test("legacy window keeps short waits and limits only unscoped long 429", () => {
  for (const [scope, seconds, expected] of [
    [undefined, "2", 2000],
    [undefined, "437907", 30_000],
    ["provider", "437907", 86_400_000],
  ] as const) {
    const window = new RateLimitWindow(() => 0);
    const pool = new ApiKeyPool(keys, undefined, window);
    const lease = pool.reserve();
    const headers = new Headers({ "retry-after": seconds });
    if (scope) headers.set("x-lcode-rate-limit-scope", scope);
    lease.observe(429, headers);
    lease.release();
    assert.equal(window.remainingMs(), expected);
    pool.dispose();
    window.dispose();
  }
});
