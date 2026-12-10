import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";
import { pluginQuotaFixture } from "./provider-quota.fixture.mjs";

for (const protocol of ["openai-chat-completions", "openai-responses", "anthropic-messages"])
  test(`MiMo ${protocol}: quota follows the actual App to Token Plan fallback`, async (t) => {
    const host = await quotaRoutingFixture(t, protocol, 1, "mimo-app", "mimo-pro");
    let appRemaining = 80,
      tokenUsed = 100;
    const detail = { planName: "Fixture", expired: false };
    const plugin = await pluginQuotaFixture(
      t,
      "mimo-app",
      ({ path, headers }) => {
        if (path === "/api/user/xiaomi/subscription/self")
          return { json: { code: 0, data: { current: { title: "Fixture App" } } } };
        if (path === "/api/user/usage")
          return {
            json: { code: 0, data: { percent: appRemaining, resetDate: "2027-01-01T00:00:00Z" } },
          };
        if (path === "/api/v1/tokenPlan/detail")
          return headers.cookie
            ? { json: { code: 0, data: detail } }
            : {
                status: 401,
                json: { loginUrl: "https://account.xiaomi.com/fixture-platform-login" },
              };
        if (path === "/fixture-platform-login")
          return { status: 302, headers: { location: "https://platform.xiaomimimo.com/sts" } };
        if (path === "/sts")
          return {
            headers: { "set-cookie": "serviceToken=fixture-platform; Path=/; Secure" },
            json: { code: 0, data: detail },
          };
        if (path === "/api/v1/tokenPlan/usage")
          return {
            json: {
              code: 0,
              data: {
                monthUsage: { items: [{ name: "month_total_token", used: tokenUsed, limit: 100 }] },
              },
            },
          };
        if (path === "/api/v1/tokenPlan/apiKey")
          return {
            json: { code: 0, data: { openaiBaseUrl: "https://token-plan-sgp.xiaomimimo.com/v1" } },
          };
        if (path === "/api/v1/tokenPlan/apiKey/raw")
          return { json: { code: 0, data: "tp-fixture-only" } };
        if (path === "/api/route/chat/completions")
          return { status: 403, json: { error: { code: "membership_required" } } };
        if (path === "/v1/chat/completions") return { json: { id: "fixture-result", choices: [] } };
      },
      {
        type: "oauth",
        access: JSON.stringify({ serviceToken: "fixture-app" }),
        refresh: JSON.stringify({
          userId: "fixture-user",
          passToken: "fixture-pass",
          region: "SGP",
        }),
        expires: Date.parse("2100-01-01T00:00:00Z"),
      },
    );
    host.setQuota(plugin.quota);
    assert.equal((await host.send("app-first")).status, 200);
    assert.equal((await host.send("app-cached")).status, 200);
    const app = await host.service.getQuota(host.ids[0]);
    assert.equal(app.partial, undefined);
    assert.equal(
      app.windows.find((window) => window.name === "Token Plan · API key").kind,
      "informational",
    );

    const response = await plugin.fetch(
      new Request("https://mimo-server-sgp.xiaomimimo.com/api/route/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "mimo-pro",
          messages: [{ role: "user", content: "fixture" }],
        }),
      }),
    );
    assert.equal(response.status, 200);
    await response.text();
    assert.equal(
      plugin.calls.filter(({ path }) => path === "/api/route/chat/completions").length,
      1,
    );
    assert.equal(plugin.calls.filter(({ path }) => path === "/v1/chat/completions").length, 1);

    const token = await host.service.getQuota(host.ids[0], true);
    assert.equal(token.partial, undefined);
    assert.equal(token.windows.find((window) => window.name === "7 days").kind, "informational");
    assert.notEqual(
      token.windows.find((window) => window.name === "Token Plan · API key").kind,
      "informational",
    );
    const denied = await host.send("token-exhausted");
    assert.equal(denied.status, 409);
    assert.equal(denied.headers.get("x-zcode-routing-reason"), "quota-exhausted");
    assert.equal(host.posts.length, 2);

    appRemaining = 0;
    tokenUsed = 20;
    await host.service.getQuota(host.ids[0], true);
    assert.equal((await host.send("token-recovered")).status, 200);
    assert.equal((await host.send("token-cached")).status, 200);
    assert.equal(host.posts.length, 4);
  });
