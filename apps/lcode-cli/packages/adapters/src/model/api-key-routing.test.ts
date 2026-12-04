import assert from "node:assert/strict";
import test from "node:test";
import { ApiKeyPool, ApiKeyPoolRegistry } from "./api-key-pool.js";
import { withApiKeyLease } from "./api-key-fetch.js";

const keys = ["a", "b"].map((id) => ({ id, apiKey: `synthetic-${id}`, enabled: true }));
test("HTTP headers and Runner release cannot free an active response body or permit a duplicate POST", async () => {
  const registry = new ApiKeyPoolRegistry();
  const pool = registry.get("fixture", "generation", keys.slice(0, 1), {
    version: 1,
    strategy: "primary-backup",
  });
  const lease = pool.reserve();
  let calls = 0;
  const send = withApiKeyLease(
    async () => {
      calls++;
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("chunk"));
          },
        }),
      );
    },
    lease,
    "openai",
  );
  const response = await send("https://fixture.invalid", { method: "POST" });
  lease.release();
  assert.equal(
    pool.readRoutingDiagnostics().items.reduce((sum, item) => sum + item.inFlight, 0),
    1,
  );
  await assert.rejects(send("https://fixture.invalid", { method: "POST" }), /already-dispatched/);
  assert.equal(calls, 1);
  await response.body!.cancel();
  const next = pool.reserve();
  next.release();
  registry.dispose();
});

test(
  "abort racing with response headers retains the slot until body cancellation physically settles",
  { timeout: 1500 },
  async () => {
    const registry = new ApiKeyPoolRegistry();
    const pool = registry.get("fixture", "generation", keys.slice(0, 1), {
      version: 1,
      strategy: "primary-backup",
    });
    const controller = new AbortController();
    const lease = pool.reserve({
      attemptId: "abort",
      scopeKey: "scope",
      signal: controller.signal,
    });
    let cancel!: () => void, end!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const physicalEnd = new Promise<void>((resolve) => {
      end = resolve;
    });
    const complete = lease.end!;
    lease.end = (success) => {
      complete(success);
      end();
    };
    const send = withApiKeyLease(
      async () => {
        controller.abort();
        return new Response(new ReadableStream({ cancel: () => cancellation }));
      },
      lease,
      "openai",
    );
    await assert.rejects(send("https://fixture.invalid", { signal: controller.signal }));
    lease.release();
    assert.equal(
      pool.readRoutingDiagnostics().items.reduce((sum, item) => sum + item.inFlight, 0),
      1,
    );
    cancel();
    await physicalEnd;
    const next = pool.reserve();
    next.release();
    registry.dispose();
  },
);

test(
  "closing a pending read on abort is not evidence that upstream cancellation has settled",
  { timeout: 1500 },
  async () => {
    const registry = new ApiKeyPoolRegistry();
    const pool = registry.get("fixture", "generation", keys.slice(0, 1), {
      version: 1,
      strategy: "primary-backup",
    });
    const controller = new AbortController();
    const lease = pool.reserve({
      attemptId: "pending-read",
      scopeKey: "scope",
      signal: controller.signal,
    });
    let cancel!: () => void, end!: () => void;
    const cancellation = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const physicalEnd = new Promise<void>((resolve) => {
      end = resolve;
    });
    const complete = lease.end!;
    lease.end = (success) => {
      complete(success);
      end();
    };
    const send = withApiKeyLease(
      async () =>
        new Response(
          new ReadableStream({
            start(output) {
              output.enqueue(new Uint8Array([1]));
            },
            cancel: () => cancellation,
          }),
        ),
      lease,
      "openai",
    );
    const response = await send("https://fixture.invalid", { signal: controller.signal });
    const reader = response.body!.getReader();
    await reader.read();
    const pending = reader.read();
    controller.abort();
    await pending;
    lease.release();
    assert.equal(
      pool.readRoutingDiagnostics().items.reduce((sum, item) => sum + item.inFlight, 0),
      1,
    );
    cancel();
    await physicalEnd;
    const next = pool.reserve();
    next.release();
    registry.dispose();
  },
);

test("SR-08 abort at response headers still closes an already errored source through the body owner", async () => {
  const registry = new ApiKeyPoolRegistry();
  const pool = registry.get("fixture", "generation", keys.slice(0, 1), {
    version: 1,
    strategy: "primary-backup",
  });
  const abort = new AbortController();
  const lease = pool.reserve({
    attemptId: "headers-error",
    scopeKey: "scope",
    signal: abort.signal,
  });
  const ended = Promise.withResolvers<void>();
  const originalEnd = lease.end!;
  lease.end = (success) => {
    originalEnd(success);
    ended.resolve();
  };
  try {
    await assert.rejects(
      withApiKeyLease(
        async () => {
          const body = new ReadableStream({
            start(source) {
              source.error(new TypeError("fixture response already ended"));
            },
          });
          abort.abort();
          return new Response(body);
        },
        lease,
        "openai",
      )("https://fixture.invalid", { signal: abort.signal }),
    );
    lease.release();
    await Promise.resolve();
    assert.equal(pool.readRoutingDiagnostics()!.items[0]!.inFlight, 0);
    await ended.promise;
    const next = pool.reserve();
    next.release();
  } finally {
    registry.dispose();
  }
});
test("explicit primary routing and legacy rotation are different, routing changes retain authentication failures", () => {
  const registry = new ApiKeyPoolRegistry();
  const legacy = registry.get("fixture", "generation", keys);
  for (const id of ["a", "b", "a"]) {
    const lease = legacy.reserve();
    assert.equal(lease.key.id, id);
    lease.release();
  }
  const primary = registry.get("fixture", "generation", keys, {
    version: 1,
    strategy: "primary-backup",
  });
  for (const id of ["a", "a", "a"]) {
    const lease = primary.reserve();
    assert.equal(lease.key.id, id);
    lease.release();
  }
  const rejected = primary.reserve();
  rejected.observe(401);
  rejected.release();
  const changed = registry.get("fixture", "generation", keys, {
    version: 1,
    strategy: "share-rotation",
  });
  const next = changed.reserve();
  assert.equal(next.key.id, "b");
  next.release();
  registry.dispose();
});

test("API routing keeps concurrent reservations until physical release and learns both upstream windows", () => {
  const registry = new ApiKeyPoolRegistry();
  const pool = registry.get("fixture", "generation", keys, {
    version: 1,
    strategy: "headroom-balance",
  });
  const a = pool.reserve(),
    b = pool.reserve();
  assert.notEqual(a.key.id, b.key.id);
  const concurrent = pool.reserve();
  assert.equal(
    pool.readRoutingDiagnostics().items.reduce((sum, item) => sum + item.inFlight, 0),
    3,
  );
  concurrent.release();
  a.observe(
    200,
    new Headers({
      "x-ratelimit-limit-requests": "100",
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-limit-tokens": "100000",
      "x-ratelimit-remaining-tokens": "90000",
    }),
  );
  a.release();
  b.release();
  const next = pool.reserve();
  assert.equal(next.key.id, b.key.id);
  next.release();
  registry.dispose();
});

test("API routing parses Anthropic ratelimit headers, OpenAI Go reset durations, and reconciles request demands", () => {
  const now = Date.parse("2026-12-04T12:00:00.000Z");
  const pool = new ApiKeyPool(keys, undefined, undefined, undefined, () => now);
  pool.configureRouting({ version: 1, strategy: "headroom-balance" }, keys);
  const first = pool.reserve();
  const second = pool.reserve();
  assert.notEqual(second.key.id, first.key.id);
  first.begin?.();
  first.observe(
    200,
    new Headers({
      "anthropic-ratelimit-requests-limit": "100",
      "anthropic-ratelimit-requests-remaining": "10",
      "anthropic-ratelimit-requests-reset": "2026-12-04T12:05:00Z",
      "x-ratelimit-limit-tokens": "10000",
      "x-ratelimit-remaining-tokens": "5000",
      "x-ratelimit-reset-tokens": "2m30s",
    }),
  );
  first.end?.(true);
  first.observeUsage?.({ outcome: "success", tokens: { input: 100, output: 50, total: 150 } });
  first.release();

  second.begin?.();
  second.observe(
    200,
    new Headers({
      "anthropic-ratelimit-requests-limit": "100",
      "anthropic-ratelimit-requests-remaining": "90",
      "anthropic-ratelimit-requests-reset": "2026-12-04T12:05:00Z",
      "x-ratelimit-limit-tokens": "10000",
      "x-ratelimit-remaining-tokens": "9000",
      "x-ratelimit-reset-tokens": "2m30s",
    }),
  );
  second.end?.(true);
  second.observeUsage?.({ outcome: "success", tokens: { input: 100, output: 50, total: 150 } });
  second.release();

  const diag = pool.readRoutingDiagnostics();
  const firstItem = diag.items.find((item) => item.keyId === first.key.id)!;
  const reqWin = firstItem.windows.find((w) => w.unit === "requests")!;
  const tokWin = firstItem.windows.find((w) => w.unit === "tokens")!;
  assert.equal(reqWin.resetAt, Date.parse("2026-12-04T12:05:00Z"));
  assert.equal(tokWin.resetAt, now + 150_000);

  // 下一次请求应优先选择剩余额度更充足的 second key。
  const third = pool.reserve();
  assert.equal(third.key.id, second.key.id);
  third.release();
  pool.dispose();
});
