import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture } from "./provider-quota.fixture.mjs";

for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"]) {
  test(`Cline ${protocol}: failed balance cannot soften a complete exhausted Pass window`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "cline");
    let balanceFailed = true,
      used = 100;
    const plugin = await pluginQuotaFixture(t, "cline", ({ path }) => {
      if (path.endsWith("/users/me/plan/usage-limits"))
        return {
          json: { success: true, data: { limits: [{ type: "weekly", percentUsed: used }] } },
        };
      if (path.endsWith("/users/me"))
        return { json: { success: true, data: { id: "fixture-user" } } };
      if (path.endsWith("/balance"))
        return balanceFailed
          ? { status: 503 }
          : { json: { success: true, data: { balance: 2000000 } } };
    });
    host.setQuota(plugin.quota);
    const denied = await host.send("exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(host.posts.length, 0);
    const partial = await host.service.getQuota(host.ids[0]);
    assert.equal(partial.partial, true);
    assert.equal(partial.windows[0].quality, "fresh");
    assert.equal(partial.windows[0].usedPercent, 100);
    balanceFailed = false;
    used = 20;
    host.advance(1000);
    assert.equal((await host.send("recovered")).status, 200);
    assert.equal((await host.send("cached")).status, 200);
    assert.equal(host.quotaReads, 2);
    assert.equal(host.posts.length, 2);
  });

  test(`Cline ${protocol}: a missing limits response retains old quota until the same component recovers`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "cline");
    let limitsFailed = false,
      used = 100;
    const plugin = await pluginQuotaFixture(t, "cline", ({ path }) => {
      if (path.endsWith("/users/me/plan/usage-limits"))
        return limitsFailed
          ? { status: 503 }
          : {
              json: { success: true, data: { limits: [{ type: "weekly", percentUsed: used }] } },
            };
      if (path.endsWith("/users/me"))
        return { json: { success: true, data: { id: "fixture-user" } } };
      if (path.endsWith("/balance")) return { json: { success: true, data: { balance: 2000000 } } };
    });
    host.setQuota(plugin.quota);
    assert.equal((await host.send("known-exhausted")).status, 409);
    limitsFailed = true;
    const partial = await host.service.getQuota(host.ids[0], true);
    assert.equal(partial.partial, true);
    assert.ok(
      partial.windows.some((window) => window.usedPercent === 100 && window.quality === "stale"),
    );
    const probe = await host.send("stale-probe");
    assert.equal(probe.status, 200);
    const waiting = await host.send("still-unverified");
    assert.equal(waiting.status, 503);
    assert.equal(waiting.headers.get("x-zcode-routing-reason"), "route-cooling");
    const before = host.posts.length;
    limitsFailed = false;
    used = 20;
    host.advance(1000);
    assert.equal((await host.send("component-recovered")).status, 200);
    assert.equal((await host.send("component-cached")).status, 200);
    assert.equal(host.posts.length, before + 2);
  });
}
