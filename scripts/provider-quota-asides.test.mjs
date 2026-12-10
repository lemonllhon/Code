import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture, quotaGrant } from "./provider-quota.fixture.mjs";

for (const channel of ["minimax-code", "minimax-code-global"])
  for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"])
    test(`${channel} ${protocol}: fixed non-general group is displayed without restricting the general plan`, async (t) => {
      const host = await quotaRoutingFixture(t, protocol, 1, channel);
      let general = 80;
      const grant = { ...quotaGrant(channel), realUserID: "fixture-user" };
      const plugin = await pluginQuotaFixture(
        t,
        channel,
        ({ path }) => {
          if (path.startsWith("/matrix/api/v1/user/get_user_extra_info"))
            return {
              json: {
                data: {
                  workspaces: [
                    {
                      workspace_type: 0,
                      workspace_id: "fixture-workspace",
                      has_token_plan: true,
                      op_group_id: "fixture-group",
                    },
                  ],
                },
              },
            };
          if (path.startsWith("/matrix/api/v1/commerce/get_membership_info"))
            return {
              json: {
                data: {
                  has_token_plan: true,
                  op_group_id: "fixture-group",
                  token_plan_tier: "Fixture",
                  opcredit_balance: "10",
                },
              },
            };
          if (path.startsWith("/v1/api/openplatform/coding_plan/remains"))
            return {
              json: {
                base_resp: { status_code: 0 },
                model_remains: [
                  {
                    model_name: "general",
                    current_interval_status: 1,
                    current_interval_remaining_percent: general,
                    current_weekly_status: 3,
                  },
                  {
                    model_name: "other-group",
                    current_interval_status: 2,
                    current_weekly_status: 3,
                  },
                ],
              },
            };
        },
        grant,
      );
      host.setQuota(plugin.quota);
      assert.equal((await host.send("first")).status, 200);
      assert.equal((await host.send("second")).status, 200);
      const quota = await host.service.getQuota(host.ids[0]);
      const unrelated = quota.windows.find((window) => window.name.startsWith("Other-group"));
      assert.equal(unrelated.usedPercent, 100);
      assert.equal(unrelated.kind, "informational");
      general = 0;
      await host.service.getQuota(host.ids[0], true);
      const denied = await host.send("general-exhausted");
      assert.equal(denied.status, 409);
      assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
      assert.equal(host.posts.length, 2);
    });

for (const channel of ["minimax-code", "minimax-code-global"])
  test(`${channel}: swallowed membership failure retains old limits and recovers in the original owner`, async (t) => {
    const host = await quotaRoutingFixture(t, "anthropic-messages", 1, channel);
    let stage = 0;
    const plugin = await pluginQuotaFixture(
      t,
      channel,
      ({ path }) => {
        if (path.startsWith("/matrix/api/v1/user/get_user_extra_info"))
          return {
            json: { workspaces: [{ workspace_type: 0, workspace_id: "fixture-workspace" }] },
          };
        if (path.startsWith("/matrix/api/v1/commerce/get_membership_info"))
          return stage === 1
            ? { status: 503 }
            : { json: { has_token_plan: true, op_group_id: "fixture-group" } };
        if (path === "/v1/api/openplatform/coding_plan/remains")
          return {
            json: {
              base_resp: { status_code: 0 },
              model_remains: [
                {
                  model_name: "general",
                  current_interval_status: 1,
                  current_interval_remaining_percent: stage === 0 ? 0 : 80,
                  current_weekly_status: 3,
                },
              ],
            },
          };
      },
      { ...quotaGrant(channel), realUserID: "fixture-user" },
    );
    host.setQuota(plugin.quota);
    assert.equal((await host.send("known-exhausted")).status, 409);
    stage = 1;
    const partial = await host.service.getQuota(host.ids[0], true);
    assert.equal(partial.status, "error");
    assert.equal(partial.error, "request_failed");
    assert.equal(partial.stale, true);
    assert.ok(
      partial.windows.some((window) => window.usedPercent === 100 && window.quality === "stale"),
    );
    assert.equal((await host.send("stale-probe")).status, 200);
    const waiting = await host.send("await-membership");
    assert.equal(waiting.status, 503);
    assert.equal(waiting.headers.get("x-zcode-routing-reason"), "route-cooling");
    stage = 2;
    host.advance(1000);
    assert.equal((await host.send("recovered")).status, 200);
    assert.equal((await host.send("cached")).status, 200);
    assert.equal(host.quotaReads, 3);
    assert.equal(host.posts.length, 3);
  });
