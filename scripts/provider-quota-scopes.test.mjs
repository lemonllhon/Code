import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture, devinModelConfig } from "./provider-quota.fixture.mjs";

for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"]) {
  test(`Factory ${protocol}: fixed Core pool excludes unrelated standard quota and honors extra usage`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "factory", "glm-5.3");
    let standard = 100,
      core = 0,
      extra = false;
    const plugin = await pluginQuotaFixture(t, "factory", ({ path }) =>
      path === "/api/billing/limits"
        ? {
            json: {
              limits: {
                standard: { fiveHour: { usedPercent: standard } },
                core: { fiveHour: { usedPercent: core } },
              },
              extraUsageAllowed: extra,
              extraUsageBalanceCents: extra ? 500 : 0,
            },
          }
        : undefined,
    );
    host.setQuota(plugin.quota);
    assert.equal((await host.send("core-first")).status, 200);
    assert.equal((await host.send("core-second")).status, 200);
    core = 100;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("core-exhausted")).status, 409);
    extra = true;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("extra-usage")).status, 200);
    assert.equal(host.posts.length, 3);
    standard = undefined;
    core = 0;
    extra = false;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("unrelated-missing-first")).status, 200);
    assert.equal((await host.send("unrelated-missing-second")).status, 200);
    assert.equal(host.posts.length, 5);
  });

  test(`Cursor ${protocol}: fixed pool scopes and finite on-demand team spend constrain the correct model`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "cursor", "auto");
    let cursorUsed = 0,
      otherUsed = 100,
      onDemand = false,
      poolUsed = 100;
    const plugin = await pluginQuotaFixture(t, "cursor", ({ path }) => {
      if (path.endsWith("/GetHardLimit"))
        return { json: { hardLimit: onDemand ? 100 : 0, noUsageBasedAllowed: !onDemand } };
      if (path.endsWith("/GetCurrentPeriodUsage"))
        return {
          json: {
            planUsage: {
              autoPercentUsed: cursorUsed,
              apiPercentUsed: otherUsed,
              totalPercentUsed: 100,
            },
            spendLimitUsage: onDemand
              ? {
                  limitType: "team",
                  individualUsed: 100,
                  pooledUsed: poolUsed,
                  pooledLimit: "10000",
                }
              : {},
          },
        };
    });
    host.setQuota(plugin.quota);
    assert.equal((await host.send("auto-first")).status, 200);
    assert.equal((await host.send("auto-second")).status, 200);
    cursorUsed = 100;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("included-exhausted")).status, 409);
    onDemand = true;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("team-available-first")).status, 200);
    assert.equal((await host.send("team-available-second")).status, 200);
    poolUsed = 10000;
    await host.service.getQuota(host.ids[0], true);
    const exhausted = await host.send("team-exhausted");
    assert.equal(exhausted.status, 409);
    assert.equal(exhausted.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    const quota = await host.service.getQuota(host.ids[0]);
    const team = quota.windows.find((window) => window.name === "On-demand");
    assert.notEqual(team.unlimited, true);
    assert.equal(team.used, 100);
    assert.equal(team.limit, 100);
    assert.equal(team.remaining, 0);
    assert.equal(host.posts.length, 4);
  });

  test(`Devin ${protocol}: fixed free tier survives paid quota exhaustion while ACU budget still limits`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "devin", "swe-2-high");
    let tier = 4,
      acu = false;
    const plugin = await pluginQuotaFixture(t, "devin", ({ path }) => {
      if (path.endsWith("/GetCliModelConfigs"))
        return { bytes: devinModelConfig("swe-2-high", tier) };
      if (path.endsWith("/GetUserStatus"))
        return {
          json: {
            userStatus: {
              planStatus: {
                planInfo: { billingStrategy: "BILLING_STRATEGY_QUOTA" },
                dailyQuotaRemainingPercent: 0,
                dailyQuotaResetAtUnix: 4102444800,
                weeklyQuotaRemainingPercent: 0,
                weeklyQuotaResetAtUnix: 4102444800,
                ...(acu ? { acuLimit: 10, acuConsumed: 10 } : {}),
              },
            },
          },
        };
    });
    // 新版 quota 不等待慢目录；本用例验证已知免费模型的作用域，先完成真实目录加载。
    await plugin.models();
    host.setQuota(plugin.quota);
    assert.equal((await host.send("free-first")).status, 200);
    assert.equal((await host.send("free-second")).status, 200);
    const quota = await host.service.getQuota(host.ids[0]);
    assert.ok(quota.windows.every((window) => window.excludedModelIds?.includes("swe-2-high")));
    acu = true;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("acu-exhausted")).status, 409);
    assert.equal(host.posts.length, 2);
    tier = 1;
  });
}
