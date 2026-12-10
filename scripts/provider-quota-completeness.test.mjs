import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture } from "./provider-quota.fixture.mjs";

const channels = [
  "factory",
  "cline",
  "cursor",
  "kiro",
  "trae-cn",
  "trae-global",
  "zai",
  "bigmodel",
];

function quotaReply(channel, path, used) {
  if (channel === "factory" && path === "/api/billing/limits")
    return {
      json: { limits: { standard: { fiveHour: used === undefined ? {} : { usedPercent: used } } } },
    };
  if (channel === "cline") {
    if (path.endsWith("/users/me/plan/usage-limits"))
      return {
        json: {
          success: true,
          data: {
            limits: [{ type: "five_hour", ...(used === undefined ? {} : { percentUsed: used }) }],
          },
        },
      };
    if (path.endsWith("/users/me"))
      return { json: { success: true, data: { id: "fixture-user" } } };
    if (path.endsWith("/balance")) return { json: { success: true, data: { balance: 0 } } };
  }
  if (channel === "cursor") {
    if (path.endsWith("/GetCurrentPeriodUsage"))
      return {
        json: {
          planUsage: {
            ...(used === undefined ? {} : { autoPercentUsed: used }),
            apiPercentUsed: 0,
            totalPercentUsed: 0,
          },
          spendLimitUsage: {},
        },
      };
    if (path.endsWith("/GetHardLimit"))
      return { json: { hardLimit: 0, noUsageBasedAllowed: true } };
  }
  if (channel === "kiro" && path.startsWith("/Get-Usage-Limits"))
    return {
      json: {
        usageBreakdownList: [
          {
            usageLimitWithPrecision: 100,
            ...(used === undefined ? {} : { currentUsageWithPrecision: used }),
          },
        ],
      },
    };
  if (channel === "trae-cn" && path.endsWith("/ide_user_ent_usage"))
    return {
      json: {
        user_entitlement_pack_list: [
          {
            entitlement_base_info: { quota: { credits_limit: 100 } },
            usage: used === undefined ? {} : { credits_amount: used },
          },
        ],
      },
    };
  if (channel === "trae-global" && path.endsWith("/user_current_entitlement_list"))
    return {
      json: {
        user_entitlement_pack_list: [
          {
            entitlement_base_info: { quota: { basic_usage_limit: 100, bonus_usage_limit: 0 } },
            usage: used === undefined ? {} : { basic_usage_amount: used, bonus_usage_amount: 0 },
          },
        ],
      },
    };
  if (["zai", "bigmodel"].includes(channel)) {
    if (path.startsWith("/api/monitor/usage/quota/limit"))
      return {
        json: {
          code: 0,
          data: {
            limits: [
              {
                unit: 3,
                usage: 100,
                ...(used === undefined ? {} : { currentValue: used, remaining: 100 - used }),
              },
            ],
          },
        },
      };
    if (path.endsWith("/subscription/list")) return { json: { code: 0, data: [] } };
  }
}

for (const channel of channels)
  for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"])
    test(`${channel} ${protocol}: actual missing usage remains recoverable through Host admission`, async (t) => {
      const modelId = channel === "cursor" ? "auto" : "model";
      const host = await quotaRoutingFixture(t, protocol, 1, channel, modelId);
      let used;
      const plugin = await pluginQuotaFixture(t, channel, ({ path }) =>
        quotaReply(channel, path, used),
      );
      host.setQuota(plugin.quota);
      assert.equal((await host.send("probe")).status, 200);
      const incomplete = await host.service.getQuota(host.ids[0]);
      assert.equal(incomplete.partial, true);
      assert.ok(incomplete.windows.some((window) => window.quality === "partial"));
      const waiting = await host.send("waiting");
      assert.equal(waiting.status, 503);
      assert.equal(waiting.headers.get("x-zcode-routing-reason"), "route-cooling");
      assert.equal(host.posts.length, 1);
      assert.equal(host.quotaReads, 1);
      used = 20;
      host.advance(1000);
      assert.equal((await host.send("recovered")).status, 200);
      assert.equal((await host.send("cached")).status, 200);
      assert.equal(host.quotaReads, 2);
      assert.equal(host.posts.length, 3);
      const complete = await host.service.getQuota(host.ids[0]);
      assert.equal(complete.partial, undefined);
      assert.ok(
        complete.windows
          .filter((window) => window.kind !== "informational")
          .every((window) => window.quality === "fresh"),
      );
      used = 100;
      await host.service.getQuota(host.ids[0], true);
      const exhausted = await host.send("exhausted");
      assert.equal(exhausted.status, 409);
      assert.equal(exhausted.headers.get("x-zcode-routing-reason"), "quota-exhausted");
      assert.equal(host.posts.length, 3);
    });
