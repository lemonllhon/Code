import assert from "node:assert/strict";
import test from "node:test";
import {
  deferred,
  quotaRoutingFixture,
} from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";

test("Codex: an explicit grant survives a rounded weekly percentage until the next near-limit refresh", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 1, "codex");
  let allowed = true;
  const reset = Date.now() + 2 * 86400_000;
  f.setQuota(async () => ({
    rate_limit: {
      allowed,
      limit_reached: !allowed,
      primary_window: { used_percent: 10, reset_after_seconds: 1200 },
      secondary_window: { used_percent: 100, reset_at: reset / 1000 },
    },
  }));
  assert.equal((await f.send("first")).status, 200);
  assert.equal((await f.send("second")).status, 200);
  const quota = await f.service.getQuota(f.ids[0]!);
  assert.equal(quota.windows[1]?.usedPercent, 100);
  assert.equal(quota.windows[1]?.remainingPercent, 0);
  assert.equal(f.quotaReads, 1);
  allowed = false;
  f.advance(15_000);
  assert.equal((await f.send("denied")).status, 409);
  assert.equal(JSON.parse(f.bodies.get("denied")!).error.routing.retryAt, reset);
  assert.equal(f.quotaReads, 2);
  assert.equal(f.posts.length, 2);
});

test("Codex: no grant from credits or incomplete flags, and an explicit denial beats a low percentage", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 1, "codex");
  for (const [index, flags] of [
    {},
    { allowed: true },
    { allowed: true, limit_reached: true },
    { allowed: "true", limit_reached: false },
    { allowed: false, limit_reached: true },
  ].entries()) {
    f.setQuota(async () => ({
      credits: { balance: 50 },
      rate_limit: {
        ...flags,
        primary_window: { used_percent: flags.allowed === false ? 20 : 100 },
      },
    }));
    await f.service.getQuota(f.ids[0]!, true);
    const denied = await f.send(`denied-${index}`);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
  }
  assert.equal(f.posts.length, 0);
  f.setQuota(async () => reading("codex"));
  await f.service.getQuota(f.ids[0]!, true);
  assert.equal((await f.send("recovered")).status, 200);
  assert.equal(f.posts.length, 1);
});

function reading(channel: string) {
  if (channel === "codex") return { rate_limit: { primary_window: { used_percent: 20 } } };
  if (channel === "copilot")
    return { quota_snapshots: { chat: { entitlement: 100, quota_remaining: 80 } } };
  if (channel === "gemini") return { buckets: [{ modelId: "model", remainingFraction: 0.8 }] };
  return { windows: [{ id: "short", name: "Allowance", used: 20 }] };
}

test("WorkBuddy channel-only 403 keeps the original status and permits the next admitted request", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-chat-completions", 1, "workbuddy-ai");
  f.setResponse(() =>
    Response.json(
      { error: { code: "workbuddy_channel_rejected" } },
      { status: 403, headers: { "x-lcode-workbuddy-request-rejection": "true" } },
    ),
  );
  const denied = await f.send("channel-rejected");
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("x-lcode-workbuddy-request-rejection"), null);
  assert.equal(f.posts.length, 1);

  f.setResponse(() => new Response("accepted"));
  assert.equal((await f.send("next-request")).status, 200);
  assert.deepEqual(
    f.posts.map((post) => post.id),
    [f.ids[0], f.ids[0]],
  );

  f.setResponse(() => Response.json({ error: { code: 11140 } }, { status: 403 }));
  assert.equal((await f.send("account-restricted")).status, 403);
  assert.equal((await f.send("blocked-account")).status, 503);
  assert.equal(f.posts.length, 3);
});

for (const { id: channel } of PROVIDER_AUTH_CHANNELS)
  for (const protocol of [
    "openai-chat-completions",
    "openai-responses",
    "anthropic-messages",
  ] as const)
    test(`${channel} ${protocol}: transient quota failure recovers without manual refresh or duplicate POST`, async (t) => {
      const f = await quotaRoutingFixture(t, protocol, 1, channel);
      f.setQuota(async () => reading(channel));
      await f.service.getQuota(f.ids[0]!);
      f.advance(60_001);
      f.setQuota(async () => {
        throw new Error("fixture quota unavailable");
      });
      assert.equal((await f.send("probe")).status, 200);
      const waiting = await f.send("wait");
      assert.equal(waiting.status, 503);
      const failure = JSON.parse(f.bodies.get("wait")!).error;
      assert.equal(failure.retryable, true);
      assert.equal(failure.routing.code, "route-cooling");
      assert.equal(failure.routing.dispatch, "unsent");
      assert.equal(failure.routing.phase, "admission");
      assert.equal(failure.routing.retryAt, Date.now() + 1000);
      assert.equal(f.posts.length, 1);
      assert.equal(f.quotaReads, 2);
      assert.equal(f.service.readRoutingDiagnostics(channel)!.owner.resources.length, 1);
      f.setQuota(async () => reading(channel));
      f.advance(1000);
      assert.equal((await f.send("recovered")).status, 200);
      assert.equal((await f.send("cached")).status, 200);
      assert.equal(f.quotaReads, 3);
      assert.equal(f.posts.length, 3);
      assert.equal(f.service.readRoutingDiagnostics(channel)!.owner.resources[0]!.quality, "fresh");
    });

test("persistent quota failures back off to a bounded deadline and successful reads reset the backoff", async (t) => {
  const f = await quotaRoutingFixture(t);
  await f.service.getQuota(f.ids[0]!);
  f.advance(60_001);
  f.setQuota(async () => {
    throw new Error("fixture quota unavailable");
  });
  await f.send("probe");
  for (const [index, delay] of [1000, 2000, 4000, 8000, 16000, 30000, 30000].entries()) {
    const before = f.quotaReads;
    for (let n = 0; n < 3; n++) {
      assert.equal((await f.send(`blocked-${index}-${n}`)).status, 503);
      assert.equal(
        f.quotaReads,
        before,
        "concurrent/background requests respect the same cooldown",
      );
      assert.equal(
        JSON.parse(f.bodies.get(`blocked-${index}-${n}`)!).error.routing.retryAt,
        Date.now() + delay,
      );
    }
    f.advance(delay);
    assert.equal((await f.send(`retry-${index}`)).status, 503);
    assert.equal(f.quotaReads, before + 1);
  }
  f.setQuota(async () => reading("commandcode-plan"));
  f.advance(30_000);
  assert.equal((await f.send("recovered")).status, 200);
  f.advance(60_001);
  f.setQuota(async () => {
    throw new Error("fixture quota unavailable");
  });
  assert.equal((await f.send("second-probe")).status, 200);
  await f.send("reset-backoff");
  assert.equal(JSON.parse(f.bodies.get("reset-backoff")!).error.routing.retryAt, Date.now() + 1000);
});

test("partial quota readings use the same recovery path without promoting partial data to fresh", async (t) => {
  const f = await quotaRoutingFixture(t);
  f.setQuota(async () => ({ ...reading("commandcode-plan"), partial: true }));
  assert.equal((await f.send("probe")).status, 200);
  assert.equal((await f.send("wait")).status, 503);
  assert.equal(
    f.service.readRoutingDiagnostics("commandcode-plan")!.owner.resources[0]!.quality,
    "partial",
  );
  f.setQuota(async () => reading("commandcode-plan"));
  f.advance(1000);
  assert.equal((await f.send("recovered")).status, 200);
  assert.equal(f.quotaReads, 2);
});

for (const final of ["partial", "error"] as const)
  test(`retained quota survives consecutive partial then ${final} reads without resetting its dispatched probe`, async (t) => {
    const f = await quotaRoutingFixture(t);
    f.setQuota(async () => ({ windows: [{ id: "weekly", name: "Weekly", used: 100 }] }));
    const original = await f.service.getQuota(f.ids[0]!);
    assert.equal((await f.send("known-exhausted")).status, 409);
    f.advance(60_001);
    f.setQuota(async () => ({ partial: true, windows: [] }));
    const first = await f.service.getQuota(f.ids[0]!, true);
    assert.equal(first.checkedAt, original.checkedAt);
    assert.equal(first.windows[0]?.quality, "stale");
    assert.equal((await f.send("one-stale-probe")).status, 200);
    f.setQuota(async () => {
      if (final === "error") throw new Error("fixture quota unavailable");
      return { partial: true, windows: [] };
    });
    const repeated = await f.service.getQuota(f.ids[0]!, true);
    assert.equal(repeated.checkedAt, original.checkedAt);
    assert.equal(repeated.windows[0]?.usedPercent, 100);
    assert.equal(repeated.windows[0]?.quality, "stale");
    assert.equal((await f.send("still-waiting")).status, 503);
    assert.equal((await f.send("also-waiting")).status, 503);
    assert.equal(f.posts.length, 1);
    f.setQuota(async () => ({ windows: [{ id: "weekly", name: "Weekly", used: 20 }] }));
    await f.service.getQuota(f.ids[0]!, true);
    assert.equal((await f.send("finally-recovered")).status, 200);
    assert.equal((await f.send("cached-recovery")).status, 200);
  });

for (const first of ["unlimited", "informational", "scoped"] as const)
  test(`a duplicate ${first} row cannot hide a real limit from the unique probe`, async (t) => {
    const f = await quotaRoutingFixture(t);
    f.setQuota(async () => ({
      windows: [
        {
          id: "duplicate",
          name: "First",
          ...(first === "unlimited"
            ? { unlimited: true }
            : first === "informational"
              ? { kind: "informational", used: 0 }
              : { models: ["other-model"], used: 0 }),
        },
        { id: "duplicate", name: "Second", used: 100 },
      ],
    }));
    assert.equal((await f.send("single-probe")).status, 200);
    const waiting = await f.send("duplicate-cannot-bypass");
    assert.equal(waiting.status, 503);
    assert.equal(waiting.headers.get("x-zcode-routing-reason"), "route-cooling");
    assert.equal(f.posts.length, 1);
    const quota = await f.service.getQuota(f.ids[0]!);
    assert.equal(quota.partial, true);
    assert.equal(quota.windows.length, 1);
    assert.equal(quota.windows[0]?.kind, "unknown");
    assert.equal(quota.windows[0]?.unlimited, undefined);
    assert.equal(quota.windows[0]?.includedModelIds, undefined);
  });

test("prior model scope cannot hide a later duplicate conflict from another model's probe", async (t) => {
  const f = await quotaRoutingFixture(t);
  f.setQuota(async () => ({
    windows: [{ id: "duplicate", name: "Original", models: ["other-model"], used: 100 }],
  }));
  await f.service.getQuota(f.ids[0]!);
  f.setQuota(async () => ({
    windows: [
      { id: "duplicate", name: "First", models: ["other-model"], used: 0 },
      { id: "duplicate", name: "Second", models: ["model"], used: 100 },
    ],
  }));
  await f.service.getQuota(f.ids[0]!, true);
  assert.equal((await f.send("conflict-probe")).status, 200);
  assert.equal((await f.send("conflict-wait")).status, 503);
  assert.equal(f.posts.length, 1);
  assert.equal((await f.service.getQuota(f.ids[0]!)).windows[0]?.includedModelIds, undefined);
});

test("automatic recovery coalesces routing and UI reads, and cancelling one waiter preserves the shared read", async (t) => {
  const f = await quotaRoutingFixture(t);
  await f.service.getQuota(f.ids[0]!);
  f.advance(60_001);
  f.setQuota(async () => {
    throw new Error("fixture quota unavailable");
  });
  await f.send("probe");
  f.advance(1000);
  const began = deferred<void>(),
    pending = deferred<unknown>();
  let signal: AbortSignal | undefined;
  f.setQuota(async (context) => {
    signal = context.signal;
    began.resolve();
    return pending.promise;
  });
  const controller = new AbortController();
  const cancelled = f.send("cancelled", controller.signal);
  void cancelled.catch(() => {});
  await began.promise;
  const other = f.send("other");
  const ui = f.service.getQuota(f.ids[0]!, true);
  controller.abort();
  await assert.rejects(cancelled);
  assert.equal(signal?.aborted, false);
  pending.resolve(reading("commandcode-plan"));
  assert.equal((await other).status, 200);
  assert.equal((await ui).status, "ready");
  assert.equal(f.quotaReads, 3);
  assert.equal(f.posts.length, 2);
});

for (const action of ["disable", "remove"])
  test(`automatic recovery refuses a late quota result after account ${action}`, async (t) => {
    const f = await quotaRoutingFixture(t);
    await f.service.getQuota(f.ids[0]!);
    f.advance(60_001);
    f.setQuota(async () => {
      throw new Error("fixture quota unavailable");
    });
    await f.send("probe");
    f.advance(1000);
    const began = deferred<void>(),
      pending = deferred<unknown>();
    f.setQuota(async () => {
      began.resolve();
      return pending.promise;
    });
    const sending = f.send("late");
    await began.promise;
    if (action === "disable") await f.service.setAccountEnabled(f.ids[0]!, false);
    else await f.service.removeAccount(f.ids[0]!);
    pending.resolve(reading("commandcode-plan"));
    assert.notEqual((await sending).status, 200);
    assert.equal(f.posts.length, 1);
  });

for (const [channel, name] of [
  ["cline", "Credits"],
  ["factory", "Extra usage"],
  ["cursor", "On-demand"],
  ["zai", "Gift plans to claim in the ZCode app"],
  ["bigmodel", "Gift plans to claim in the ZCode app"],
])
  test(`${channel} informational rows do not consume the model quota probe`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    f.setQuota(async () => ({
      windows: [
        { id: "budget", name: "Budget", used: 20 },
        { name, used: 0, aside: true, display: "fixture hint" },
      ],
    }));
    assert.equal((await f.send("first")).status, 200);
    assert.equal((await f.send("second")).status, 200);
    assert.equal(f.quotaReads, 1);
    assert.equal(f.posts.length, 2);
  });

for (const channel of ["zai", "bigmodel"])
  test(`${channel} exhausted MCP and other model pools do not block a supported model`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    f.setQuota(async () => ({
      windows: [
        { name: "MCP · Month", aside: true, used: 100, amount: 100, limit: 100 },
        { name: "Other model pool", models: ["other-model"], used: 100 },
        { name: "Excluded model pool", notModels: ["model"], used: 100 },
        { name: "Superseded gift bucket", aside: true, used: 100, amount: 100, limit: 100 },
        { id: "budget", name: "Budget", used: 20 },
      ],
    }));
    assert.equal((await f.send("first")).status, 200);
    assert.equal((await f.send("second")).status, 200);
    assert.equal(f.quotaReads, 1);
  });

for (const channel of [
  "factory",
  "cursor",
  "devin",
  "kiro",
  "minimax-code",
  "qoder",
  "trae-cn",
  "zed",
])
  test(`${channel}: unrelated scoped windows and informational aside do not consume a probe`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    f.setQuota(async () => ({
      windows: [
        { name: "Unrelated", models: ["other-model"], limit: 100 },
        { name: "Excluded", notModels: ["model"], used: 100 },
        { name: "Hint", kind: "informational", used: 100 },
        { name: "Current", used: 20 },
      ],
    }));
    assert.equal((await f.send("first")).status, 200);
    assert.equal((await f.send("second")).status, 200);
    assert.equal(f.posts.length, 2);
    assert.equal(f.quotaReads, 1);
  });

for (const failure of ["missing", "component"])
  test(`a complete exhausted window still denies with a ${failure} companion`, async (t) => {
    const f = await quotaRoutingFixture(t);
    f.setQuota(async () => ({
      ...(failure === "component" ? { error: "auxiliary unavailable" } : {}),
      windows: [
        { name: "Exhausted", used: 100 },
        ...(failure === "missing" ? [{ name: "Missing", limit: 100 }] : []),
      ],
    }));
    const denied = await f.send("exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(f.posts.length, 0);
    assert.equal(f.quotaReads, 1);
  });

for (const [channel, name] of [
  ["factory", "5 hours"],
  ["factory", "Droid Core · 7 days"],
  ["cursor", "Cursor Models"],
  ["cursor", "Total"],
  ["cursor", "Grok Bot"],
  ["minimax-code", "Image · 7 days"],
])
  test(`${channel}: fixed informational ${name} aside never limits model requests`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    f.setQuota(async () => ({
      windows: [
        { name, used: 100, aside: true },
        { name: "Current", used: 20 },
      ],
    }));
    assert.equal((await f.send("first")).status, 200);
    assert.equal((await f.send("second")).status, 200);
    assert.equal(f.posts.length, 2);
  });

for (const quotaBillingPath of ["app", "token-plan", undefined])
  test(`MiMo ${quotaBillingPath ?? "unknown"} path uses only explicitly confirmed informational Token Plan aside`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, "mimo-app");
    f.setQuota(async () => ({
      quotaBillingPath,
      windows: [
        { name: "7 days", used: 20 },
        { name: "Token Plan · API key", used: 100, aside: true },
      ],
    }));
    const response = await f.send("first");
    assert.equal(response.status, quotaBillingPath === "app" ? 200 : 409);
    if (quotaBillingPath === "app") assert.equal((await f.send("second")).status, 200);
    assert.equal(f.posts.length, quotaBillingPath === "app" ? 2 : 0);
  });

for (const [channel, name] of [
  ["grok", "On-demand"],
  ["grok", "Rate limit"],
  ["devin", "ACUs"],
  ["minimax-code", "7 days"],
])
  test(`${channel}: genuine ${name} aside remains limiting`, async (t) => {
    const f = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    f.setQuota(async () => ({ windows: [{ name, used: 100, aside: true }] }));
    assert.equal(
      (await f.send("blocked")).headers.get("x-zcode-routing-reason"),
      "quota-exhausted",
    );
    assert.equal(f.posts.length, 0);
  });

test("an omitted exhausted window remains visible as stale and recovers through the original backoff", async (t) => {
  const f = await quotaRoutingFixture(t);
  f.setQuota(async () => ({ windows: [{ id: "weekly", name: "Weekly", used: 100 }] }));
  await f.service.getQuota(f.ids[0]!);
  f.setQuota(async () => ({ error: "quota unavailable", balance: "$4", windows: [] }));
  const partial = await f.service.getQuota(f.ids[0]!, true);
  assert.equal(partial.windows[0]!.usedPercent, 100);
  assert.equal(partial.windows[0]!.quality, "stale");
  await f.send("probe");
  assert.equal((await f.send("waiting")).status, 503);
  assert.ok(f.posts.length <= 1, "stale facts keep the original exclusive probe boundary");
  f.advance(1000);
  f.setQuota(async () => ({ windows: [{ id: "weekly", name: "Weekly", used: 20 }] }));
  assert.equal((await f.send("recovered")).status, 200);
  assert.equal((await f.send("cached")).status, 200);
  assert.equal(f.quotaReads, 3);
});

test("a genuine exhausted aside quota remains a hard rejection without scheduled recovery", async (t) => {
  const f = await quotaRoutingFixture(t);
  f.setQuota(async () => ({
    windows: [{ name: "Budget", used: 100, aside: true, amount: 100, limit: 100 }],
  }));
  const response = await f.send("exhausted");
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("x-zcode-routing-reason"), "quota-exhausted");
  assert.equal(f.posts.length, 0);
  assert.equal(f.quotaReads, 1);
});

test("automatic quota recovery preserves uncovered consumption and cannot reopen an exhausted budget", async (t) => {
  const f = await quotaRoutingFixture(t);
  const budget = {
    windows: [
      {
        id: "budget",
        name: "Budget",
        remaining: 1,
        limit: 1,
        unit: "requests",
        kind: "budget",
        instanceId: "period",
      },
    ],
  };
  f.setQuota(async () => budget);
  await f.service.getQuota(f.ids[0]!);
  f.advance(60_001);
  f.setQuota(async () => {
    throw new Error("fixture quota unavailable");
  });
  assert.equal((await f.send("spent")).status, 200);
  assert.equal((await f.send("wait")).status, 503);
  f.advance(1000);
  f.setQuota(async () => budget);
  const blocked = await f.send("not-covered");
  assert.equal(blocked.status, 409);
  assert.equal(blocked.headers.get("x-zcode-routing-reason"), "quota-exhausted");
  assert.equal(f.posts.length, 1);
  assert.equal(f.quotaReads, 3);
  assert.equal(
    f.service.readRoutingDiagnostics("commandcode-plan")!.owner.resources[0]!.available,
    0,
  );
});
