import assert from "node:assert/strict";
import test from "node:test";
import type { AuthGrant } from "@lcode/provider-node";
import type { ProviderAccountQuota, ProviderAccountQuotaWindow } from "@lcode/shared";
import { admitProviderAccount } from "./providerAccountAdmission.js";
import { setStoredAccountEnabled } from "./providerAccountCleanup.js";
import { resolveProviderAccountRoutes } from "./providerAccountRouting.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

const routes = ["a", "b"].map((connectionId) => ({
  account: { connectionId, generation: 1, channelId: "fixture" },
  model: {
    id: "model",
    name: "Model",
    protocol: "openai-chat-completions" as const,
    baseURL: "https://fixture.invalid/v1",
  },
}));
const invocation = (attemptId: string) => ({
  capability: "single-attempt-routing-v1" as const,
  workspaceKey: "workspace",
  sessionId: "session",
  attemptId,
  turnId: attemptId,
});
function owner(
  windows: (id: string) => ProviderAccountQuotaWindow[],
  reading: Partial<ProviderAccountQuota> = {},
) {
  return new ProviderAccountScheduler(async () => ({ version: 1, strategy: "headroom-balance" }), {
    peek: (id) => ({
      revision: 1,
      value: {
        connectionId: id,
        source: "upstream",
        status: "ready",
        stale: false,
        ...reading,
        windows: windows(id),
      } satisfies ProviderAccountQuota,
    }),
  });
}
const window = (
  id: string,
  remaining: number,
  extra: Partial<ProviderAccountQuotaWindow> = {},
): ProviderAccountQuotaWindow => ({
  id,
  name: id,
  remaining,
  limit: 100,
  unit: "requests",
  kind: "budget",
  stableId: true,
  ...extra,
});
const request = () =>
  new Request("https://oauth.invalid/v1/chat/completions", {
    method: "POST",
    body: '{"model":"model"}',
  });

test("only the bound account is exhausted, while an independent actor can still send", async (t) => {
  let exhausted: string | undefined;
  const reset = Date.now() + 86400_000;
  const scheduler = new ProviderAccountScheduler(async () => undefined, {
    peek: (id) => ({
      revision: exhausted ? 2 : 1,
      value: {
        connectionId: id,
        source: "upstream",
        status: "ready",
        stale: false,
        windows: [
          {
            id: "week",
            name: "week",
            kind: "rate",
            usedPercent: id === exhausted ? 100 : 10,
            resetAt: new Date(reset).toISOString(),
          },
        ],
      },
    }),
  });
  t.after(() => scheduler.dispose());
  const reserve = (attemptId: string, actorId: string) =>
    scheduler.reserve("fixture", routes, request(), {
      ...invocation(attemptId),
      actorId,
      turnId: "turn",
    });
  const first = await reserve("first", "main");
  exhausted = first.lease.routeId;
  first.lease.dispatch();
  first.finish(
    routes.find((r) => r.account.connectionId === exhausted)!.account,
    new Response("ok"),
    true,
  );
  await assert.rejects(reserve("continuation", "main"), {
    details: {
      code: "quota-exhausted",
      phase: "admission",
      dispatch: "unsent",
      scope: "account",
      retryAt: reset,
    },
  });
  const next = await reserve("separate", "child");
  assert.notEqual(next.lease.routeId, exhausted);
  next.lease.cancel();
});

const channel = { id: "plugin-lemon-codex", name: "Lemon Codex" };
const grant = {
  type: "oauth" as const,
  accountId: "fixture",
  access: "original",
  profile: { roles: ["a", "b"], organization: "one" },
};

async function boundSession(scheduler: ProviderAccountScheduler) {
  const accounts: StoredAccount[] = [];
  const admit = (value: AuthGrant) => admitProviderAccount(accounts, channel, value);
  admit(grant);
  const account = accounts[0]!;
  const model = { ...routes[0]!.model, routingPortability: "provider-session-bound" as const };
  account.models = [model];
  const reserve = (turn: string) =>
    scheduler.reserve(
      channel.id,
      resolveProviderAccountRoutes(accounts, channel.id, model.id),
      request(),
      invocation(turn),
    );
  const first = await reserve("first");
  first.lease.dispatch();
  first.finish(account, new Response("ok"), true);
  // 另一个合法候选不得接管原账号的会话。
  admit({ ...grant, accountId: "other", access: "other" });
  accounts[1]!.models = [model];
  const aborted: string[] = [];
  const enable = (enabled: boolean) =>
    setStoredAccountEnabled(
      {
        mutate: async (update) => update(accounts),
        abort: (id) => aborted.push(id),
      },
      account.connectionId,
      enabled,
    );
  return { account, admit, reserve, enable, aborted };
}

for (const operation of ["repeat enable", "reorder grant keys"]) {
  test(`a bound session survives an equivalent account write: ${operation}`, async (t) => {
    const scheduler = owner(() => []);
    t.after(() => scheduler.dispose());
    const { account, admit, reserve, enable, aborted } = await boundSession(scheduler);
    if (operation === "repeat enable") await enable(true);
    else {
      const equivalent = {
        profile: { organization: "one", omitted: undefined, roles: ["a", "b"] },
        access: grant.access,
        accountId: grant.accountId,
        type: grant.type,
      };
      assert.equal(admit(equivalent).status, "exists");
    }
    const next = await reserve("next");
    assert.equal(next.lease.routeId, account.connectionId);
    next.lease.cancel();
    assert.deepEqual([account.generation, account.routingEpoch], [1, 1]);
    assert.deepEqual(aborted, []);
  });
}

test("only actual enable transitions invalidate a binding and abort once on disable", async (t) => {
  const scheduler = owner(() => []);
  t.after(() => scheduler.dispose());
  const { account, reserve, enable, aborted } = await boundSession(scheduler);
  await enable(false);
  await enable(false);
  assert.deepEqual(aborted, [account.connectionId]);
  assert.deepEqual([account.generation, account.routingEpoch], [2, 2]);
  await assert.rejects(reserve("disabled"), { code: "binding-blocked" });
  await enable(true);
  assert.deepEqual([account.generation, account.routingEpoch], [3, 3]);
  await assert.rejects(reserve("reenabled"), { code: "binding-blocked" });
});

for (const [update, next] of [
  ["access", { ...grant, access: "updated" }],
  ["array order", { ...grant, profile: { ...grant.profile, roles: ["b", "a"] } }],
  ["explicit null", { ...grant, profile: { ...grant.profile, extra: null } }],
  ["expired", grant],
] as const) {
  test(`a bound session remains isolated after an actual grant update: ${update}`, async (t) => {
    const scheduler = owner(() => []);
    t.after(() => scheduler.dispose());
    const { account, admit, reserve } = await boundSession(scheduler);
    if (update === "expired") account.authorizationStatus = "expired";
    assert.equal(admit(next).status, "updated");
    assert.deepEqual([account.generation, account.routingEpoch], [2, 2]);
    assert.equal(account.authorizationStatus, undefined);
    await assert.rejects(reserve("updated"), { code: "binding-blocked", retryable: false });
  });
}

test("agy reauthorization keeps old session binding isolated while a new session can start", async () => {
  const scheduler = owner(() => []);
  try {
    const original = [
      {
        ...routes[0]!,
        account: { ...routes[0]!.account, routingEpoch: 1 },
        model: { ...routes[0]!.model, routingPortability: "provider-session-bound" as const },
      },
    ];
    const first = await scheduler.reserve("agy-cli", original, request(), invocation("initial"));
    first.lease.dispatch();
    first.finish(original[0]!.account, new Response("ok"), true);
    const updated = [
      { ...original[0]!, account: { ...original[0]!.account, generation: 2, routingEpoch: 2 } },
    ];
    await assert.rejects(
      scheduler.reserve("agy-cli", updated, request(), invocation("reauthorized")),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, "binding-blocked");
        assert.equal((error as { retryable?: boolean }).retryable, false);
        return true;
      },
    );
    const fresh = await scheduler.reserve("agy-cli", updated, request(), {
      ...invocation("new-conversation"),
      sessionId: "fresh-session",
    });
    assert.equal(fresh.lease.routeId, updated[0]!.account.connectionId);
    fresh.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});

test("ZCode stable gift identity keeps uncovered debit across display rename, reorder and newer reading", async () => {
  let revision = 1;
  let windows = [
    window("zcode-gift-fixture-a", 1),
    window("zcode-gift-fixture-b", 10, { kind: "informational" }),
  ];
  const scheduler = new ProviderAccountScheduler(async () => null, {
    peek: (id) => ({
      revision,
      value: { connectionId: id, source: "upstream", status: "ready", stale: false, windows },
    }),
  });
  try {
    const first = await scheduler.reserve(
      "zai",
      routes.slice(0, 1),
      request(),
      invocation("gift-first"),
    );
    first.lease.dispatch();
    first.finish(routes[0]!.account, new Response("ok"), true);
    revision++;
    windows = windows.reverse().map((w) => ({ ...w, name: "New display name" }));
    await assert.rejects(
      scheduler.reserve("zai", routes.slice(0, 1), request(), invocation("gift-second")),
      /quota-exhausted/,
    );
  } finally {
    scheduler.dispose();
  }
});

test("ZCode quota membership follows the driver's case-insensitive model IDs; other providers remain exact", async () => {
  const upper = [{ ...routes[0]!, model: { ...routes[0]!.model, id: "GLM-5.3-Flash" } }];
  for (const channel of ["zai", "bigmodel", "fixture"]) {
    const scheduler = owner(() => [window("gift", 0, { includedModelIds: ["glm-5.3-flash"] })]);
    try {
      if (channel === "fixture") {
        const selected = await scheduler.reserve(channel, upper, request(), invocation(channel));
        selected.lease.cancel();
      } else
        await assert.rejects(
          scheduler.reserve(channel, upper, request(), invocation(channel)),
          /quota-exhausted/,
        );
    } finally {
      scheduler.dispose();
    }
  }
});

test("ZCode explicit exclusions win even when quota and directory model casing differs", async () => {
  const scheduler = owner(() => [
    window("unrelated", 0, { includedModelIds: ["MODEL"], excludedModelIds: ["MODEL"] }),
  ]);
  try {
    const selected = await scheduler.reserve(
      "zai",
      routes.slice(0, 1),
      request(),
      invocation("excluded"),
    );
    selected.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});

test("per-window fresh exhaustion remains a hard denial under root partial", async () => {
  const scheduler = owner(
    () => [
      window("missing", 20, { quality: "partial" }),
      window("exhausted", 0, { quality: "fresh" }),
    ],
    { partial: true },
  );
  try {
    await assert.rejects(
      scheduler.reserve("fixture", routes.slice(0, 1), request(), invocation("known-exhausted")),
      /quota-exhausted/,
    );
    const quality = new Map(
      scheduler
        .readDiagnostics("fixture")!
        .owner.resources.map((resource) => [JSON.parse(resource.resourceId)[3], resource.quality]),
    );
    assert.equal(quality.get("missing"), "partial");
    assert.equal(quality.get("exhausted"), "fresh");
  } finally {
    scheduler.dispose();
  }
});

test("explicit partial and stale window qualities survive the original projection", async () => {
  for (const quality of ["partial", "stale"] as const) {
    const scheduler = owner(() => [window("uncertain", 0, { quality })]);
    try {
      const selected = await scheduler.reserve(
        "fixture",
        routes.slice(0, 1),
        request(),
        invocation(quality),
      );
      assert.equal(scheduler.readDiagnostics("fixture")!.owner.resources[0]!.quality, quality);
      selected.lease.cancel();
    } finally {
      scheduler.dispose();
    }
  }
});

test("legacy root partial remains conservative without trusted window quality", async () => {
  const scheduler = owner(() => [window("legacy", 0)], { partial: true });
  try {
    const selected = await scheduler.reserve(
      "fixture",
      routes.slice(0, 1),
      request(),
      invocation("legacy"),
    );
    assert.equal(scheduler.readDiagnostics("fixture")!.owner.resources[0]!.quality, "partial");
    selected.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});

test("OAuth monthly cooldown retains the exact future reset beyond 24 hours", async () => {
  let now = Date.now();
  const resetAt = now + 9 * 86400000;
  const scheduler = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "reliable-first" }),
    { peek: () => undefined },
    { now: () => now },
  );
  try {
    const first = await scheduler.reserve(
      "fixture",
      routes,
      request(),
      invocation("monthly-first"),
    );
    first!.lease.dispatch();
    first!.finish(
      routes[0]!.account,
      new Response("monthly", {
        status: 429,
        headers: { "x-lcode-quota-reset-at": String(resetAt) },
      }),
    );
    now += 2 * 86400000;
    await assert.rejects(
      scheduler.reserve("fixture", routes, request(), invocation("monthly-second")),
      /route-cooling/,
    );
    now = resetAt + 1;
    const recovered = await scheduler.reserve(
      "fixture",
      routes,
      request(),
      invocation("monthly-probe"),
    );
    recovered!.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});

test("original quota cache projects short and weekly windows as an intersection", async () => {
  const scheduler = owner((id) => [window("short", id === "a" ? 0 : 20), window("weekly", 90)]);
  const selected = await scheduler.reserve("fixture", routes, request(), invocation("one"));
  assert.equal(selected!.lease.routeId, "b");
  selected!.lease.cancel();
  scheduler.dispose();
});

test("shared organization metadata prevents two accounts reserving the last request", async () => {
  const scheduler = owner(() => [
    window("weekly", 1, {
      scope: "organization",
      quotaPoolId: "fixture-team",
      instanceId: "period-1",
    }),
  ]);
  const first = await scheduler.reserve("fixture", routes, request(), invocation("one"));
  await assert.rejects(
    scheduler.reserve("fixture", routes, request(), invocation("two")),
    /quota-exhausted/,
  );
  const diagnostic = scheduler.readDiagnostics("fixture")!;
  assert.equal(diagnostic.owner.resources.length, 1);
  assert.equal(diagnostic.owner.resources[0]!.readingRemaining, 1);
  assert.equal(diagnostic.owner.resources[0]!.reserved, 1);
  assert.equal(diagnostic.owner.resources[0]!.available, 0);
  const repeated = scheduler.readDiagnostics("fixture")!;
  assert.deepEqual(
    { ...repeated, asOf: 0, owner: { ...repeated.owner, asOf: 0 } },
    { ...diagnostic, asOf: 0, owner: { ...diagnostic.owner, asOf: 0 } },
  );
  first!.lease.cancel();
  scheduler.dispose();
});

test("display pool labels never merge account balances, and excluded models win", async () => {
  const scheduler = owner(() => [
    window("weekly", 1, { pool: "Same display label" }),
    window("other-model", 0, { includedModelIds: ["model"], excludedModelIds: ["model"] }),
  ]);
  const first = await scheduler.reserve("fixture", routes, request(), invocation("one"));
  const second = await scheduler.reserve("fixture", routes, request(), invocation("two"));
  assert.notEqual(first!.lease.routeId, second!.lease.routeId);
  first!.lease.cancel();
  second!.lease.cancel();
  scheduler.dispose();
});

test("rolling reset hints cannot manufacture new quota instances during refresh", async () => {
  let resetAt = new Date(Date.now() + 60_000).toISOString();
  const scheduler = owner(() => [window("short", 1, { resetMode: "rolling", resetAt })]);
  const first = await scheduler.reserve(
    "fixture",
    routes.slice(0, 1),
    request(),
    invocation("one"),
  );
  first!.lease.dispatch();
  first!.finish(routes[0]!.account, new Response("ok"), true);
  resetAt = new Date(Date.now() + 120_000).toISOString();
  await assert.rejects(
    scheduler.reserve("fixture", routes.slice(0, 1), request(), invocation("two")),
    /quota-exhausted/,
  );
  scheduler.dispose();
});

test("an explicitly shared cooldown cannot be bypassed by selecting another account", async () => {
  const scheduler = owner(() => []);
  const first = await scheduler.reserve("fixture", routes, request(), invocation("one"));
  first!.lease.dispatch();
  first!.finish(
    routes[0]!.account,
    new Response("limited", {
      status: 429,
      headers: { "x-lcode-rate-limit-scope": "shared", "retry-after": "120" },
    }),
  );
  await assert.rejects(
    scheduler.reserve("fixture", routes.slice(1), request(), invocation("two")),
    /route-cooling/,
  );
  scheduler.dispose();
});

test("model-scoped rejection does not mark an account's other models as exhausted", async () => {
  const scheduler = owner(() => []);
  const first = await scheduler.reserve(
    "fixture",
    routes.slice(0, 1),
    request(),
    invocation("one"),
  );
  first!.lease.dispatch();
  // 模型隔离需要驱动确认的局部限流；未知 scope 的 429 现按 provider 保守处理。
  first!.finish(
    routes[0]!.account,
    new Response("limited", { status: 429, headers: { "x-lcode-rate-limit-scope": "model" } }),
  );
  const other = [
    { account: routes[0]!.account, model: { ...routes[0]!.model, id: "other-model" } },
  ];
  const next = await scheduler.reserve("fixture", other, request(), invocation("two"));
  assert.equal(next!.lease.routeId, "a");
  next!.lease.cancel();
  scheduler.dispose();
});

test("fresh credentials clear only their auth rejection and cannot erase quota debits", async () => {
  const scheduler = owner(() => [window("weekly", 1)]);
  const original = routes.slice(0, 1);
  const first = (await scheduler.reserve("fixture", original, request(), invocation("old")))!;
  first.lease.dispatch();
  first.finish(original[0]!.account, new Response(null, { status: 401 }));
  const refreshed = [{ ...original[0]!, account: { ...original[0]!.account, generation: 2 } }];
  await assert.rejects(
    scheduler.reserve("fixture", refreshed, request(), invocation("new")),
    /quota-exhausted/,
  );
  scheduler.dispose();
});

test("expired auth quarantine cannot hide a model cooldown after credential refresh", async () => {
  const scheduler = owner(() => []);
  const original = routes.slice(0, 1);
  const first = (await scheduler.reserve("fixture", original, request(), invocation("old")))!;
  first.lease.dispatch();
  first.finish(original[0]!.account, new Response(null, { status: 401 }));
  const refreshed = [{ ...original[0]!, account: { ...original[0]!.account, generation: 2 } }];
  const next = (await scheduler.reserve("fixture", refreshed, request(), invocation("new")))!;
  next.lease.dispatch();
  next.finish(
    refreshed[0]!.account,
    new Response(null, { status: 429, headers: { "retry-after": "120" } }),
  );
  const again = [{ ...refreshed[0]!, account: { ...refreshed[0]!.account, generation: 3 } }];
  await assert.rejects(
    scheduler.reserve("fixture", again, request(), invocation("again")),
    /route-cooling/,
  );
  scheduler.dispose();
});

test("OAuth requests-unit expiring-balance windows settle actualDemands=1 and activate expiry-first", async () => {
  let now = Date.parse("2026-12-04T12:00:00.000Z");
  const expiresIso = new Date(now + 1_800_000).toISOString();
  const scheduler = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "expiry-first" }),
    {
      peek: (id) => ({
        revision: 1,
        value: {
          connectionId: id,
          source: "upstream",
          status: "ready",
          stale: false,
          windows:
            id === "a"
              ? [
                  window("bonus", 500, {
                    kind: "expiring-balance",
                    expiresAt: expiresIso,
                    limit: 500,
                    unit: "requests",
                  }),
                ]
              : [window("regular", 500, { kind: "budget", limit: 500, unit: "requests" })],
        },
      }),
    },
    { now: () => now },
  );
  try {
    for (let index = 0; index < 8; index++) {
      now = Date.parse("2026-12-04T12:00:00.000Z") + index * 10_000;
      const ctx = invocation(`warm-${index}`);
      const lease = (await scheduler.reserve("fixture", routes.slice(0, 1), request(), ctx))!;
      lease.lease.dispatch();
      lease.finish(routes[0]!.account, new Response("ok"), true);
      scheduler.observeUsage(ctx, { outcome: "success", statusCode: 200, workUnits: 4096 });
    }
    const chosen = (await scheduler.reserve("fixture", routes, request(), invocation("pick")))!;
    assert.equal(chosen.plan.effectiveStrategy, "expiry-first");
    assert.equal(chosen.lease.routeId, "a");
    chosen.lease.cancel();
  } finally {
    scheduler.dispose();
  }
});

for (const [status, code, keepsBinding] of [
  [502, "server_error", true],
  [503, "server_error", true],
  [409, "tool_ack_unconfirmed_transport", true],
  [400, "tool_ack_unconfirmed_invalid", true],
  [400, "thread_observation_lost", true],
  [400, "invalid_request_error", false],
] as const)
  for (const feedback of ["before", "after"] as const)
    test(`HTTP ${status} ${code} with feedback ${feedback} finish respects delivery certainty`, async (t) => {
      const scheduler = owner(() => []);
      t.after(() => scheduler.dispose());
      const origin = routes[0]!;
      const ctx = invocation("first");
      const first = await scheduler.reserve("fixture", [origin], request(), ctx);
      first.lease.dispatch();
      const response = new Response(null, {
        status,
        headers: { "x-lcode-rate-limit-scope": "request", "x-lcode-driver-error-code": code },
      });
      first.observeHeaders(response);
      assert.equal(first.canFailover(response), false);
      const report = () =>
        scheduler.observeUsage(ctx, {
          statusCode: status,
          outcome: "failed",
          rateLimitScope: "request",
          replaySafeFailure: status === 400,
        });
      if (feedback === "before") report();
      first.finish(origin.account, response);
      if (feedback === "after") report();
      const continuation = scheduler.reserve("fixture", [routes[1]!], request(), {
        ...ctx,
        attemptId: "continuation",
      });
      if (keepsBinding) await assert.rejects(continuation, { code: "binding-blocked" });
      else (await continuation).lease.cancel();
    });

test("request-scoped 502 failure does not put shared account model into cooling or block sibling sessions", async () => {
  const scheduler = owner(() => []);
  const singleAccount = routes.slice(0, 1);
  try {
    const sessionA = (await scheduler.reserve(
      "fixture",
      singleAccount,
      request(),
      invocation("sess-a"),
    ))!;
    sessionA.lease.dispatch();
    sessionA.finish(
      singleAccount[0]!.account,
      new Response("thread replay error", {
        status: 502,
        headers: { "x-lcode-rate-limit-scope": "request" },
      }),
    );
    scheduler.observeUsage(invocation("sess-a"), {
      outcome: "failed",
      statusCode: 502,
      rateLimitScope: "request",
      retryAfterMs: 2000,
    });

    // 同账号并发会话 B 与 C 可同时获得许可并派发，不会被单许可 probing 挡在门外
    const sessionB = (await scheduler.reserve(
      "fixture",
      singleAccount,
      request(),
      invocation("sess-b"),
    ))!;
    const sessionC = (await scheduler.reserve(
      "fixture",
      singleAccount,
      request(),
      invocation("sess-c"),
    ))!;
    assert.equal(sessionB.lease.dispatch(), true);
    assert.equal(sessionC.lease.dispatch(), true);
    sessionB.finish(singleAccount[0]!.account, new Response("ok"), true);
    sessionC.finish(singleAccount[0]!.account, new Response("ok"), true);
  } finally {
    scheduler.dispose();
  }
});
