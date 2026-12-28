import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { quotaRoutingFixture } from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";

const neon = "gemini-4-neon";
const claude = "claude-opus";
const fixture = (t: TestContext) =>
  quotaRoutingFixture(t, "anthropic-messages", 1, "antigravity-cli", [
    neon,
    neon + "-high",
    claude,
  ]);

test("Antigravity CLI: unmapped pool readings stay visible without blocking Neon (#44)", async (t) => {
  const f = await fixture(t);
  const reset = Date.now() + 165 * 60_000;
  f.setQuota(async () => ({
    windows: [
      { pool: "Gemini", name: "7 days", aside: true, used: 45 },
      { pool: "Gemini", name: "5 hours", aside: true, used: 6 },
      { pool: "Claude & GPT", name: "7 days", aside: true, used: 50 },
      { pool: "Claude & GPT", name: "5 hours", aside: true, used: 100, resetsAt: reset },
    ],
  }));
  const quota = await f.service.getQuota(f.ids[0]!);
  assert.equal((await f.send("neon")).status, 200);
  assert.deepEqual(
    quota.windows.map((w) => w.remainingPercent),
    [55, 94, 50, 0],
  );
  assert.equal(quota.windows[3]?.pool, "Claude & GPT");
  assert.equal(quota.windows[3]?.resetAt, new Date(reset).toISOString());
  assert.ok(quota.windows.every((w) => w.kind === "informational"));
  assert.equal(f.quotaReads, 1);
  assert.equal(f.posts.length, 1);
});

test("Antigravity CLI: a filtered pool label does not widen a group's scope", async (t) => {
  const f = await fixture(t);
  f.setQuota(async () => ({
    windows: [{ pool: "Long name ".repeat(20), name: "5 hours", aside: true, used: 100 }],
  }));
  const quota = await f.service.getQuota(f.ids[0]!);
  assert.equal(quota.windows[0]?.pool, undefined);
  assert.equal(quota.windows[0]?.remainingPercent, 0);
  assert.equal((await f.send("neon")).status, 200);
});

test("Antigravity CLI: switching models uses the current pool and only its reset time", async (t) => {
  const f = await fixture(t);
  const reset = Date.now() + 3_600_000;
  const claudePool = { pool: "Claude", name: "5 hours", models: [claude], aside: true };
  const geminiPool = {
    pool: "Gemini",
    name: "5 hours",
    includedModelIds: [neon, neon + "-high"],
    aside: true,
  };
  const unknown = {
    pool: "Unmapped",
    name: "7 days",
    aside: true,
    used: 100,
    resetsAt: reset + 86_400_000,
  };
  f.setQuota(async () => ({
    windows: [unknown, { ...claudePool, used: 100, resetsAt: reset }, { ...geminiPool, used: 6 }],
  }));
  const denied = await f.sendForModel(claude, "first");
  assert.equal(denied.status, 409);
  const { routing } = JSON.parse(f.bodies.get("first")!).error;
  assert.equal(routing.code, "quota-exhausted");
  assert.equal(routing.dispatch, "unsent");
  assert.equal(routing.retryAt, reset);
  assert.equal((await f.send("switch")).status, 200);
  assert.equal(f.quotaReads, 1);
  f.setQuota(async () => ({
    windows: [{ ...geminiPool, used: 100, resetsAt: reset }, { ...claudePool, used: 10 }, unknown],
  }));
  await f.service.getQuota(f.ids[0]!, true);
  assert.equal((await f.sendForModel(neon + "-high", "variant")).status, 409);
  assert.equal((await f.sendForModel(claude, "back")).status, 200);
  assert.equal(f.posts.length, 2);
});

test("Antigravity CLI: actual account and shared limits still block both models", async (t) => {
  const f = await fixture(t);
  for (const [i, limit] of [
    {},
    { aside: true, pool: " " },
    { pool: "Total" },
    { aside: true, pool: "Total", scope: "account" },
    { aside: true, pool: "Shared", scope: "shared", quotaPoolId: "shared" },
  ].entries()) {
    f.setQuota(async () => ({
      windows: [{ name: "5 hours", used: 100, ...limit }],
    }));
    await f.service.getQuota(f.ids[0]!, true);
    for (const model of [claude, neon]) {
      const response = await f.sendForModel(model, model + i);
      assert.equal(response.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    }
  }
  assert.equal(f.posts.length, 0);
});
