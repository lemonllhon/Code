import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";

test("real Host 402 resumes from an automatic quota read after recharge without manual refresh", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 1, "codex", "gpt-fixture");
  let credits = 0;
  f.setQuota(async () => ({
    rate_limit: { primary_window: { used_percent: 20, reset_after_seconds: 3600 } },
    credits: { balance: credits },
  }));
  f.setResponse(() => new Response('{"error":{"message":"fixture exhausted"}}', { status: 402 }));
  const refusal = await f.send("first");
  assert.equal(refusal.status, 402);
  assert.equal(refusal.headers.get("x-lcode-credit-exhausted"), "codex");
  assert.equal(f.bodies.get("first"), '{"error":{"message":"fixture exhausted"}}');
  const blocked = await f.send("blocked");
  assert.equal(blocked.status, 503);
  assert.equal(blocked.headers.get("x-zcode-routing-reason"), "route-cooling");
  assert.equal(f.posts.length, 1);
  const reads = f.quotaReads;
  credits = 5;
  f.setResponse(() => new Response("recovered"));
  f.advance(5 * 60000);
  const recovered = await f.send("automatic-recovery");
  assert.equal(recovered.status, 200);
  assert.ok(f.quotaReads > reads);
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0]!.id, f.posts[1]!.id);
});
