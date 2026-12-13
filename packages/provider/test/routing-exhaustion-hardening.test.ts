import assert from "node:assert/strict";
import test from "node:test";
import {
  RoutingError,
  RoutingScheduler,
  type RoutingCandidate,
  type RoutingWindow,
} from "@lcode/provider";

function candidate(id: string, extra: Partial<RoutingCandidate> = {}): RoutingCandidate {
  return {
    id,
    generation: "g1",
    windows: [],
    portability: "portable",
    ...extra,
  };
}

function window(resourceId: string, extra: Partial<RoutingWindow> = {}): RoutingWindow {
  return {
    resourceId,
    instanceId: "inst-1",
    stableId: true,
    resetMode: "fixed",
    revision: 1,
    kind: "periodic-limit",
    quality: "fresh",
    ...extra,
  };
}

test("informational windows do not mark candidate quota as known", () => {
  let now = 10_000;
  const candidates = [
    candidate("info-only", {
      windows: [
        window("w-info", {
          kind: "informational",
          remaining: 1000,
          limit: 1000,
          usedPercent: 0,
          unit: "requests",
        }),
      ],
    }),
    candidate("known-real", {
      windows: [
        window("w-real", {
          kind: "periodic-limit",
          remaining: 80,
          limit: 100,
          usedPercent: 20,
          unit: "requests",
        }),
      ],
    }),
  ];
  const arrayScheduler = new RoutingScheduler(
    { version: 1, strategy: "headroom-balance" },
    { now: () => now },
  );
  const arrayPlan = arrayScheduler.plan(candidates, { attemptId: "a1", scopeKey: "s1" });
  assert.equal(arrayPlan.routes[0], "known-real");

  const indexedScheduler = new RoutingScheduler(
    { version: 1, strategy: "headroom-balance" },
    { now: () => now },
  );
  indexedScheduler.setDirectory(
    candidates.map((c) => c.id),
    (id) => candidates.find((c) => c.id === id)!,
  );
  const lease = indexedScheduler.reserveIndexed({ attemptId: "a1", scopeKey: "s1" });
  assert.equal(lease.routeId, "known-real");
  lease.cancel();
  arrayScheduler.dispose();
  indexedScheduler.dispose();
});

test("usedPercent above 100 is treated as quota-exhausted", () => {
  const now = 10_000;
  const candidates = [
    candidate("overused", {
      windows: [
        window("w-over", {
          usedPercent: 105,
          resetAt: now + 60_000,
        }),
      ],
    }),
    candidate("healthy", {
      windows: [
        window("w-ok", {
          usedPercent: 10,
          resetAt: now + 60_000,
        }),
      ],
    }),
  ];
  const scheduler = new RoutingScheduler(
    { version: 1, strategy: "primary-backup" },
    { now: () => now },
  );
  const plan = scheduler.plan(candidates, { attemptId: "a1", scopeKey: "s1" });
  assert.equal(plan.excluded.overused, "quota-exhausted");
  assert.equal(plan.routes[0], "healthy");
  scheduler.dispose();
});

test("expiry-first performs bounded unknown exploration on the 32nd selection in both array and indexed paths", () => {
  const now = 10_000;
  const candidates = [
    candidate("expiring", {
      windows: [
        window("w-exp", {
          kind: "expiring-balance",
          remaining: 500,
          limit: 1000,
          unit: "requests",
          expiresAt: now + 30 * 60_000,
        }),
      ],
    }),
    candidate("unknown", { windows: [] }),
  ];
  for (const indexed of [false, true]) {
    const scheduler = new RoutingScheduler(
      { version: 1, strategy: "expiry-first" },
      { now: () => now },
    );
    if (indexed) {
      scheduler.setDirectory(
        candidates.map((c) => c.id),
        (id) => candidates.find((c) => c.id === id)!,
      );
    }
    const picked: string[] = [];
    for (let i = 0; i < 32; i++) {
      const req = { attemptId: `a-${i}`, scopeKey: `s-${i}` };
      const lease = indexed ? scheduler.reserveIndexed(req) : scheduler.reserve(candidates, req);
      picked.push(lease.routeId);
      lease.dispatch();
      lease.finish({ outcome: "success", statusCode: 200 });
    }
    assert.equal(picked[0], "expiring");
    assert.equal(picked[30], "expiring");
    assert.equal(
      picked[31],
      "unknown",
      `expected 32nd selection to explore unknown candidate (indexed=${indexed})`,
    );
    scheduler.dispose();
  }
});

test("all-excluded rejection prefers recoverable route-cooling with earliest retryAt in array and indexed paths", () => {
  const now = 10_000;
  const candidates = [
    candidate("exhausted", {
      windows: [
        window("w-ex", {
          remaining: 0,
          limit: 100,
          usedPercent: 100,
          resetAt: now + 300_000,
        }),
      ],
    }),
    candidate("cooling-late", {
      unavailable: "route-cooling",
      availableAt: now + 120_000,
    }),
    candidate("cooling-early", {
      unavailable: "route-cooling",
      availableAt: now + 15_000,
    }),
  ];
  for (const indexed of [false, true]) {
    const scheduler = new RoutingScheduler(
      { version: 1, strategy: "reliable-first" },
      { now: () => now },
    );
    if (indexed) {
      scheduler.setDirectory(
        candidates.map((c) => c.id),
        (id) => candidates.find((c) => c.id === id)!,
      );
    }
    assert.throws(
      () =>
        indexed
          ? scheduler.reserveIndexed({ attemptId: "a1", scopeKey: "s1" })
          : scheduler.reserve(candidates, { attemptId: "a1", scopeKey: "s1" }),
      (error: unknown) => {
        assert.ok(error instanceof RoutingError);
        assert.equal(error.code, "route-cooling");
        assert.equal(error.details.retryAt, now + 15_000);
        return true;
      },
    );
    scheduler.dispose();
  }
});

test("all-exhausted fresh windows with known resetAt expose earliest retryAt", () => {
  const now = 10_000;
  const candidates = [
    candidate("a", {
      windows: [window("wa", { remaining: 0, limit: 10, usedPercent: 100, resetAt: now + 60_000 })],
    }),
    candidate("b", {
      windows: [window("wb", { remaining: 0, limit: 10, usedPercent: 100, resetAt: now + 20_000 })],
    }),
  ];
  const scheduler = new RoutingScheduler(
    { version: 1, strategy: "primary-backup" },
    { now: () => now },
  );
  assert.throws(
    () => scheduler.reserve(candidates, { attemptId: "a1", scopeKey: "s1" }),
    (error: unknown) => {
      assert.ok(error instanceof RoutingError);
      assert.equal(error.code, "quota-exhausted");
      assert.equal(error.details.retryAt, now + 20_000);
      return true;
    },
  );
  scheduler.dispose();
});

test("late observeUsage without statusCode preserves prior 4xx statusCode and does not mark route degraded", () => {
  let now = 10_000;
  const candidates = [candidate("a"), candidate("b")];
  const scheduler = new RoutingScheduler(
    { version: 1, strategy: "reliable-first" },
    { now: () => now },
  );
  // 先让 a 积累 8 次成功进入 ready（score=0，优于未知的 b score=1）。
  for (let i = 0; i < 8; i++) {
    const lease = scheduler.reserve([candidate("a")], {
      attemptId: `ok-${i}`,
      scopeKey: `ok-${i}`,
    });
    lease.dispatch();
    lease.finish({ outcome: "success", statusCode: 200 });
    now += 100;
  }
  // 再给 a 两次 400 请求错误：物理 finish 先记录 statusCode=400 & outcome=unknown，随后 observeUsage 只提交 outcome=failed。
  // 若 400 被覆盖为 undefined，failureRate 会升至 20% (>=5%) 导致 a 掉到 b 后面；保留 400 后 a 仍应优先。
  for (let i = 0; i < 2; i++) {
    const lease = scheduler.reserve([candidate("a")], {
      attemptId: `bad-${i}`,
      scopeKey: `bad-${i}`,
    });
    lease.dispatch();
    lease.finish({ outcome: "unknown", statusCode: 400 });
    lease.observeUsage({ outcome: "failed" });
    now += 100;
  }
  const next = scheduler.plan(candidates, { attemptId: "a-next", scopeKey: "s-next" });
  assert.equal(next.routes[0], "a");
  scheduler.dispose();
});
