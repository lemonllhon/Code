import assert from "node:assert/strict";
import test from "node:test";
import { deferred, quotaRoutingFixture } from "./providerAccountQuotaRefresh.fixture.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";

function reading(channel: string) {
  if (channel === "codex") return { rate_limit: { primary_window: { used_percent: 20 } } };
  if (channel === "copilot")
    return { quota_snapshots: { chat: { entitlement: 100, quota_remaining: 80 } } };
  if (channel === "gemini") return { buckets: [{ modelId: "model", remainingFraction: 0.8 }] };
  if (channel === "antigravity")
    return { models: { model: { quotaInfo: { remainingFraction: 0.8 } } } };
  return { windows: [{ id: "short", name: "Allowance", used: 20 }] };
}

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
