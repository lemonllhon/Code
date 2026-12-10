import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture, quotaGrant } from "./provider-quota.fixture.mjs";

for (const plan of ["weekly", "monthly", "enterprise"])
  test(`actual Cursor ${plan} window routes through on-demand and enforces its cap`, async (t) => {
    const host = await quotaRoutingFixture(t, "openai-chat-completions", 1, "cursor");
    let spend = 100;
    const grant = quotaGrant("cursor");
    grant.access =
      "e30." +
      Buffer.from(JSON.stringify({ exp: 4102444800, sub: "user|fixture" })).toString("base64url") +
      ".fixture";
    const plugin = await pluginQuotaFixture(
      t,
      "cursor",
      ({ path }) => {
        if (path.endsWith("/GetPlanInfo"))
          return {
            json: {
              isMerged: true,
              planInfo: { planName: plan, includedUsagePeriod: plan === "weekly" ? 2 : 1 },
            },
          };
        if (path.endsWith("/GetHardLimit")) return { json: { hardLimit: 10 } };
        if (path.endsWith("/GetCurrentPeriodUsage"))
          return {
            json:
              plan === "enterprise"
                ? {}
                : {
                    planUsage: { totalPercentUsed: 100 },
                    spendLimitUsage: { individualUsed: spend },
                  },
          };
        if (path === "/api/usage-summary")
          return {
            json: {
              membershipType: "enterprise",
              individualUsage: { overall: { enabled: true, used: 2000, limit: 2000 } },
              teamUsage: { onDemand: { enabled: true, used: spend, limit: 1000 } },
            },
          };
        return { json: {} };
      },
      grant,
    );
    host.setQuota(plugin.quota);
    const first = await host.send("available");
    assert.equal(first.status, 200);
    const quota = await host.service.getQuota(host.ids[0]);
    assert.equal(
      quota.windows.find(
        (w) =>
          w.name ===
          (plan === "enterprise" ? "Enterprise" : plan === "weekly" ? "Weekly" : "Monthly"),
      ).kind,
      "informational",
    );
    const od = quota.windows.find((w) => w.name === "On-demand");
    assert.equal(od.remaining, 9);
    assert.equal(od.limit, 10);
    spend = 1000;
    await host.service.getQuota(host.ids[0], true);
    const denied = await host.send("exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(host.posts.length, 1);
  });
