import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderAccountQuota, ProviderAccountQuotaWindow } from "@lcode/shared";
import { quotaRoutingFixture } from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";

const issued = Date.parse("2026-10-22T04:00:00Z");
const resetAt = issued + 5 * 86_400_000;
function weekly(
  remaining: number,
  fields: Partial<ProviderAccountQuotaWindow> = {},
): ProviderAccountQuotaWindow {
  return {
    name: "Weekly",
    id: "weekly",
    kind: "rate",
    remaining,
    limit: 100,
    unit: "requests",
    resetAt: new Date(resetAt).toISOString(),
    ...fields,
  };
}

function scheduler(channel: string) {
  let now = issued;
  let revision = 1;
  let reading: ProviderAccountQuota = {
    connectionId: "account",
    source: "upstream",
    status: "ready",
    stale: false,
    windows: [weekly(80)],
  };
  let readStartedAt = issued;
  const owner = new ProviderAccountScheduler(
    async () => ({ version: 1, strategy: "primary-backup" }),
    { peek: () => ({ value: reading, revision, readStartedAt }) },
    { now: () => now },
  );
  const account = { channelId: channel, connectionId: "account", generation: 1 };
  let attempt = 0;
  const reserve = (model = "m") =>
    owner.reserve(
      channel,
      [
        {
          account,
          model: {
            id: model,
            name: "Model",
            protocol: "openai-responses",
            baseURL: "https://fixture.invalid",
          },
        },
      ],
      new Request("https://fixture.invalid"),
      {
        capability: "single-attempt-routing-v1",
        workspaceKey: "fixture",
        sessionId: String(++attempt),
        attemptId: String(attempt),
        turnId: String(attempt),
      },
    );
  const update = (
    windows: ProviderAccountQuotaWindow[],
    stale = false,
    partial = false,
    started?: number,
  ) => {
    revision++;
    now += 1000;
    readStartedAt = started ?? now;
    reading = { ...reading, windows, stale, partial };
  };
  const reject = async (
    status: number,
    scope?: string,
    atRefusal?: ProviderAccountQuotaWindow[],
    partial = false,
  ) => {
    const selected = await reserve();
    selected.lease.dispatch();
    if (atRefusal) update(atRefusal, false, partial);
    const response = await selected.normalizeResponse(
      Response.json(
        { error: { type: "usage_limit_reached", resets_at: resetAt / 1000 } },
        {
          status,
          headers: {
            "retry-after": "432000",
            ...(scope ? { "x-lcode-rate-limit-scope": scope } : {}),
          },
        },
      ),
    );
    selected.observeHeaders(response);
    selected.finish(account, response);
    return response;
  };
  return { owner, reserve, update, reject };
}

test("every OAuth channel honors early resets of account-specific 429 after a newly observed exhaustion", async () => {
  for (const { id } of [...PROVIDER_AUTH_CHANNELS, { id: "plugin-fixture" }]) {
    const f = scheduler(id);
    try {
      const response = await f.reject(429);
      assert.equal(response.headers.get("x-lcode-rate-limit-scope"), "key", id);
      assert.equal(response.headers.get("x-lcode-quota-reset-at"), String(resetAt));
      f.update([weekly(80)]);
      await assert.rejects(f.reserve(), /route-cooling/);
      f.update([weekly(0)]);
      await assert.rejects(f.reserve(), /route-cooling/);
      f.update([weekly(95)]);
      (await f.reserve()).lease.cancel();
      assert.equal(f.owner.readDiagnostics(id)!.recoveryCount, 0, id);
    } finally {
      f.owner.dispose();
    }
  }
});

test("OAuth 402 requires every exhausted window to be refreshed after rejection", async (t) => {
  const f = scheduler("workbuddy");
  t.after(() => f.owner.dispose());
  const short = (n: number) => weekly(n, { id: "short" });
  await f.reject(402, undefined, [weekly(0), short(0)]);
  f.update([weekly(80), short(80)], false, false, issued);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80), short(80)], true);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80), short(80)], false, true);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80)]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80), short(80)]);
  (await f.reserve()).lease.cancel();
});

test("model cooldown is not cleared by unrelated account or other model allowance", async (t) => {
  const f = scheduler("gemini");
  t.after(() => f.owner.dispose());
  await f.reject(429, "model", [weekly(0, { modelId: "m" })]);
  f.update([weekly(80, { modelId: "other" })]);
  (await f.reserve("other")).lease.cancel();
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80)]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80, { modelId: "m" })]);
  (await f.reserve()).lease.cancel();
});

test("shared pool 429 uses only the assigned pool and explicit provider scope remains blocked", async (t) => {
  const pool = (n: number) => weekly(n, { scope: "shared", quotaPoolId: "group" });
  for (const scope of ["pool", "provider"]) {
    const f = scheduler("claude");
    t.after(() => f.owner.dispose());
    f.update([pool(50)]);
    await f.reject(429, scope, [pool(0)]);
    f.update([pool(90)]);
    if (scope === "provider") await assert.rejects(f.reserve(), /route-cooling/);
    else (await f.reserve()).lease.cancel();
  }
});

test("two explicit quota refreshes between sends retain exhaustion and subsequent renewal", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 1, "codex");
  let used = 10;
  f.setQuota(async () => ({
    rate_limit: { secondary_window: { used_percent: used, reset_at: resetAt / 1000 } },
  }));
  f.setResponse(() =>
    Response.json(
      { error: { type: "usage_limit_reached", resets_at: resetAt / 1000 } },
      { status: 429, headers: { "retry-after": "432000" } },
    ),
  );
  assert.equal((await f.send("rejected")).status, 429);
  f.advance(1000);
  used = 100;
  await f.service.getQuota(f.ids[0]!, true);
  f.advance(1000);
  used = 0;
  await f.service.getQuota(f.ids[0]!, true);
  f.setResponse(() => new Response("ok"));
  assert.equal((await f.send("recovered")).status, 200);
  assert.equal(f.posts.length, 2);
});

test("WorkBuddy named credits can refill between sends after moving to a different list position", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-chat-completions", 1, "workbuddy");
  let amount = 90;
  f.setQuota(async () => ({
    windows: [
      ...(amount < 90 ? [{ name: "Note", kind: "informational", used: 0 }] : []),
      { name: "Credits", amount, limit: 100, unit: "credits" },
    ],
  }));
  f.setResponse(() => new Response("spent", { status: 402 }));
  assert.equal((await f.send("rejected")).status, 402);
  f.setResponse(() => new Response("ok"));
  for (const used of [85, 0]) {
    amount = used;
    f.advance(1000);
    await f.service.getQuota(f.ids[0]!, true);
    assert.equal((await f.send("usage-" + used)).status, used === 0 ? 200 : 503);
  }
  assert.equal(f.posts.length, 2);
});

test("named quota recovery rejects ambiguous, mismatched, unknown and untrusted sources", async (t) => {
  const named = (remaining: number, fields: Partial<ProviderAccountQuotaWindow> = {}) =>
    weekly(remaining, { id: "window-0", kind: undefined, ...fields });
  for (const fields of [
    { name: "Allowance" },
    { kind: "unknown" as const },
    { kind: "informational" as const },
    { stableId: false },
    { scope: "unknown" as const },
  ]) {
    const f = scheduler("workbuddy");
    t.after(() => f.owner.dispose());
    await f.reject(402, undefined, [named(0, fields)]);
    f.update([named(100, fields)]);
    await assert.rejects(f.reserve(), /route-cooling/);
  }
  const f = scheduler("workbuddy");
  t.after(() => f.owner.dispose());
  await f.reject(402, undefined, [named(0)]);
  f.update([named(100, { name: "Different" })]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([named(100), named(100, { id: "window-1" })]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([named(60, { id: "window-1" })]);
  (await f.reserve()).lease.cancel();
});

test("Codex credit increase still clears a 402 without a rate window reset", async (t) => {
  const f = scheduler("codex");
  t.after(() => f.owner.dispose());
  const credits = (n: number) => weekly(n, { id: "credits", kind: "informational" });
  await f.reject(402, undefined, [weekly(80), credits(2)]);
  f.update([weekly(80), credits(2)]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(80), credits(3)]);
  (await f.reserve()).lease.cancel();
});

test("a partial snapshot with an exhausted window cannot become an empty baseline", async (t) => {
  const f = scheduler("claude");
  t.after(() => f.owner.dispose());
  await f.reject(
    402,
    undefined,
    [weekly(0), weekly(80, { id: "short", quality: "partial" })],
    true,
  );
  f.update([weekly(0, { id: "short" })]);
  await assert.rejects(f.reserve(), /route-cooling/);
  f.update([weekly(90, { id: "short" })]);
  await assert.rejects(f.reserve(), /route-cooling/);
});

test("manual quota updates include shared pools scoped to a non-first model", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-chat-completions", 1, "claude", ["m1", "m2"]);
  let remaining = 15;
  f.setQuota(async () => ({
    windows: [
      {
        id: "pool",
        name: "Pool",
        model: "m2",
        kind: "rate",
        scope: "shared",
        quotaPoolId: "group",
        remaining,
        limit: 100,
      },
    ],
  }));
  f.setResponse(
    () =>
      new Response("spent", {
        status: 429,
        headers: { "retry-after": "600", "x-lcode-rate-limit-scope": "pool" },
      }),
  );
  assert.equal((await f.sendForModel("m2", "rejected")).status, 429);
  for (const next of [0, 12]) {
    remaining = next;
    f.advance(1000);
    await f.service.getQuota(f.ids[0]!, true);
  }
  f.setResponse(() => new Response("ok"));
  assert.equal((await f.sendForModel("m2", "recovered")).status, 200);
  assert.equal(f.posts.length, 2);
});
