import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { ProviderConfigObject } from "@lcode/provider";
import { ProviderApiKeyQuotas } from "./providerApiKeyQuotas.js";
import { projectOAuthRoutingDiagnostics } from "./providerAccountRoutingDiagnostics.js";

function apiConfig(
  baseUrl: string,
  keys: { id: string; apiKey: string; label?: string; enabled?: boolean }[],
): ProviderConfigObject {
  return {
    api: { type: "openai-chat-completions", baseUrl },
    access: { type: "api-key", apiKeys: keys },
  };
}

test("ProviderApiKeyQuotas reads DeepSeek, OpenRouter, Moonshot, and SiliconFlow over loopback HTTP", async (t) => {
  const hits: Record<string, number> = {};
  const server = createServer((req, res) => {
    const key = req.headers.authorization ?? "";
    hits[req.url ?? ""] = (hits[req.url ?? ""] ?? 0) + 1;
    res.setHeader("content-type", "application/json");
    if (req.url === "/user/balance" && key.startsWith("Bearer ds-ok")) {
      res.end(
        JSON.stringify({
          is_available: true,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "42.50",
              granted_balance: "10.00",
              topped_up_balance: "32.50",
            },
          ],
        }),
      );
      return;
    }
    if (req.url === "/api/v1/key" && key === "Bearer or-ok") {
      res.end(
        JSON.stringify({
          data: {
            limit: 50,
            limit_remaining: 37.25,
            usage: 12.75,
            is_free_tier: false,
            limit_reset: "2026-12-31T00:00:00Z",
          },
        }),
      );
      return;
    }
    if (req.url === "/v1/users/me/balance" && key === "Bearer ms-ok") {
      res.end(
        JSON.stringify({
          data: { available_balance: 18.8, voucher_balance: 8.8, cash_balance: 10 },
        }),
      );
      return;
    }
    if (req.url === "/v1/user/info" && key === "Bearer sf-ok") {
      res.end(
        JSON.stringify({
          data: { totalBalance: "25.00", balance: "5.00", chargeBalance: "20.00" },
        }),
      );
      return;
    }
    res.statusCode = 401;
    res.end(JSON.stringify({ error: { message: "secret-upstream-token-leak" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;

  let now = Date.parse("2026-12-04T12:00:00Z");
  const quotas = new ProviderApiKeyQuotas(
    () => globalThis.fetch,
    () => now,
  );
  t.after(() => quotas.dispose());

  const ds = await quotas.read(
    "deepseek",
    apiConfig(baseURL, [
      { id: "k1", apiKey: "ds-ok", label: "主账号" },
      { id: "k2", apiKey: "ds-bad", label: "sk-secret-should-hide-1234567890" },
    ]),
    { saveGeneration: "1", templateId: "deepseek" },
  );
  assert.equal(ds.supported, true);
  assert.equal(ds.adapterId, "deepseek");
  assert.equal(ds.status, "ready");
  assert.equal(ds.items[0]!.balance, 42.5);
  assert.equal(ds.items[0]!.grantedBalance, 10);
  assert.equal(ds.items[0]!.toppedUpBalance, 32.5);
  assert.equal(ds.items[0]!.currency, "CNY");
  assert.equal(ds.items[1]!.status, "error");
  assert.equal(ds.items[1]!.error, "auth_failed");
  assert.equal(ds.items[1]!.keyLabel, undefined);
  assert.equal(JSON.stringify(ds).includes("secret-upstream-token-leak"), false);

  // 缓存命中不重复打上游；强制刷新可更新。
  await quotas.read(
    "deepseek",
    apiConfig(baseURL, [{ id: "k1", apiKey: "ds-ok", label: "主账号" }]),
    { saveGeneration: "1", templateId: "deepseek" },
  );
  assert.equal(hits["/user/balance"], 2);

  const or = await quotas.read("openrouter", apiConfig(baseURL, [{ id: "k1", apiKey: "or-ok" }]), {
    saveGeneration: "1",
    templateId: "openrouter",
  });
  assert.equal(or.items[0]!.limit, 50);
  assert.equal(or.items[0]!.remaining, 37.25);
  assert.equal(or.items[0]!.used, 12.75);
  assert.equal(or.items[0]!.currency, "USD");

  const ms = await quotas.read(
    "moonshot-kimi",
    apiConfig(baseURL, [{ id: "k1", apiKey: "ms-ok" }]),
    { saveGeneration: "1", templateId: "moonshot-kimi" },
  );
  assert.equal(ms.items[0]!.balance, 18.8);
  assert.equal(ms.items[0]!.grantedBalance, 8.8);

  const sf = await quotas.read("siliconflow", apiConfig(baseURL, [{ id: "k1", apiKey: "sf-ok" }]), {
    saveGeneration: "1",
    templateId: "siliconflow",
  });
  assert.equal(sf.items[0]!.balance, 25);
  assert.equal(sf.items[0]!.toppedUpBalance, 20);

  // 不支持公开余额接口的供应商零外部请求直接返回 unsupported。
  const openai = await quotas.read(
    "openai",
    apiConfig("https://api.openai.com/v1", [{ id: "k1", apiKey: "oa-key" }]),
    { saveGeneration: "1", templateId: "openai" },
  );
  assert.equal(openai.supported, false);
  assert.equal(openai.status, "unsupported");
  assert.equal(openai.totalEnabledKeys, 1);

  // 超过 10 把 Key 默认只查前 10 把并标 truncated=true，避免向大 Key 池群发请求。
  const manyKeys = Array.from({ length: 15 }, (_, index) => ({
    id: `key-${index}`,
    apiKey: `ds-ok-${index}`,
  }));
  const batch = await quotas.read("deepseek", apiConfig(baseURL, manyKeys), {
    saveGeneration: "2",
    templateId: "deepseek",
  });
  assert.equal(batch.totalEnabledKeys, 15);
  assert.equal(batch.truncated, true);
  assert.equal(batch.items.length, 10);
  now += 61_000;
});

test("ProviderApiKeyQuotas retains stale previous balance on transient failure and deduplicates concurrent flights", async () => {
  let fail = false;
  let calls = 0;
  let now = Date.parse("2026-12-04T12:00:00Z");
  const quotas = new ProviderApiKeyQuotas(
    () => async () => {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (fail) return new Response("err", { status: 503 });
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: "CNY", total_balance: "99.00" }],
      });
    },
    () => now,
  );
  const config = apiConfig("https://api.deepseek.com/v1", [{ id: "k1", apiKey: "ds-ok" }]);
  const [first, second] = await Promise.all([
    quotas.read("deepseek", config, { saveGeneration: "1", templateId: "deepseek" }),
    quotas.read("deepseek", config, { saveGeneration: "1", templateId: "deepseek" }),
  ]);
  assert.equal(calls, 1);
  assert.equal(first.items[0]!.balance, 99);
  assert.equal(second.items[0]!.balance, 99);

  fail = true;
  now += 70_000;
  const failed = await quotas.read("deepseek", config, {
    saveGeneration: "1",
    templateId: "deepseek",
  });
  assert.equal(failed.items[0]!.status, "error");
  assert.equal(failed.items[0]!.stale, true);
  assert.equal(failed.items[0]!.balance, 99);
  quotas.dispose();
});

test("projectOAuthRoutingDiagnostics safely projects effective strategy, fallback reason, and counts", () => {
  const cold = projectOAuthRoutingDiagnostics("expiry-first", null, 1000);
  assert.equal(cold.requestedStrategy, "expiry-first");
  assert.equal(cold.effectiveStrategy, "expiry-first");
  assert.equal(cold.coolingCount, 0);

  const live = projectOAuthRoutingDiagnostics(
    "expiry-first",
    {
      asOf: 2000,
      owner: {
        source: "local-owner",
        asOf: 2000,
        revision: 3,
        reservations: 2,
        attempts: 1,
        debitRecords: 0,
        resourceCount: 0,
        resourcesTruncated: false,
        resources: [],
        lastDecision: {
          sequence: 5,
          requestedStrategy: "expiry-first",
          effectiveStrategy: "share-rotation",
          fallbackReason: "expiry-unverifiable",
          routeId: "conn-secret-id",
          phase: "ended",
          outcome: "success",
        },
      },
      feedback: { retained: 0, unresolved: 0, capacity: 64 },
      recovery: [
        {
          resource: "account:a",
          revision: 1,
          phase: "cooling",
          retryAt: 5000,
        },
      ],
      recoveryCount: 1,
      recoveryTruncated: false,
      blockedCount: 1,
    },
    2000,
  );
  assert.equal(live.requestedStrategy, "expiry-first");
  assert.equal(live.effectiveStrategy, "share-rotation");
  assert.equal(live.fallbackReason, "expiry-unverifiable");
  assert.equal(live.activeReservations, 2);
  assert.equal(live.coolingCount, 1);
  assert.equal(live.blockedCount, 1);
  assert.equal(JSON.stringify(live).includes("conn-secret-id"), false);
});
