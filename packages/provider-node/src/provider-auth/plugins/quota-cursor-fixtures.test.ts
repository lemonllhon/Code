import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";

interface Window {
  name: string;
  used?: number;
  amount?: number;
  limit?: number;
  unlimited?: boolean;
  display?: string;
  unit?: string;
}
interface Scenario {
  name: string;
  spend: Record<string, unknown>;
  hard?: Record<string, unknown>;
  vendor: { kind: string; usedDollars?: number; limitDollars?: number };
  expected?: { used?: number; amount?: number; limit?: number; unlimited: boolean };
}
const scenarios: Scenario[] = [
  {
    name: "team finite pool uses pool spend instead of individual spend",
    spend: { limitType: "team", individualUsed: 300, pooledLimit: "50000", pooledUsed: 12500 },
    hard: { hardLimit: 20 },
    vendor: { kind: "fixed", usedDollars: 125, limitDollars: 500 },
    expected: { used: 25, amount: 125, limit: 500, unlimited: false },
  },
  {
    name: "team explicit individual limit wins even when hard disables usage",
    spend: {
      limitType: "team",
      individualLimit: "2000",
      individualUsed: 500,
      pooledLimit: "50000",
      pooledUsed: 50000,
    },
    hard: { hardLimit: 0, noUsageBasedAllowed: true },
    vendor: { kind: "fixed", usedDollars: 5, limitDollars: 20 },
    expected: { used: 25, amount: 5, limit: 20, unlimited: false },
  },
  {
    name: "team finite pool stays finite when hard request fails",
    spend: { limitType: "team", pooledLimit: "50000", pooledUsed: 50000 },
    vendor: { kind: "fixed", usedDollars: 500, limitDollars: 500 },
    expected: { used: 100, amount: 500, limit: 500, unlimited: false },
  },
  {
    name: "team missing pooledUsed preserves known limit without individual usage",
    spend: { limitType: "team", individualUsed: 300, pooledLimit: "50000" },
    hard: { hardLimit: 20 },
    vendor: { kind: "fixed", usedDollars: 0, limitDollars: 500 },
    expected: { limit: 500, unlimited: false },
  },
  {
    name: "team pooledRemaining supplies explicit same-pool usage",
    spend: {
      limitType: "team",
      individualUsed: 300,
      pooledLimit: "50000",
      pooledRemaining: "37500",
    },
    hard: { hardLimit: 20 },
    vendor: { kind: "fixed", usedDollars: 0, limitDollars: 500 },
    expected: { used: 25, amount: 125, limit: 500, unlimited: false },
  },
  {
    name: "team explicit absent finite pool permits unlimited individual spend",
    spend: { limitType: "team", individualUsed: 300, pooledLimit: "0" },
    hard: { hardLimit: 20 },
    vendor: { kind: "unlimited", usedDollars: 3 },
    expected: { amount: 3, unlimited: true },
  },
  {
    name: "team missing pool limit cannot become unlimited",
    spend: { limitType: "team", individualUsed: 300 },
    hard: { hardLimit: 20 },
    vendor: { kind: "unlimited", usedDollars: 3 },
    expected: { amount: 3, unlimited: false },
  },
  {
    name: "team explicit own zero disables before any finite pool",
    spend: { limitType: "team", individualLimit: "0", pooledLimit: "50000", pooledUsed: 0 },
    hard: { hardLimit: 2147483647 },
    vendor: { kind: "disabled", usedDollars: 0 },
  },
  {
    name: "team hard zero disables before finite pool",
    spend: { limitType: "team", pooledLimit: "50000", pooledUsed: 0 },
    hard: { hardLimit: 0 },
    vendor: { kind: "disabled", usedDollars: 0 },
  },
  {
    name: "personal successful hard dollars override individual cents",
    spend: { individualLimit: "2000", individualUsed: "500" },
    hard: { hardLimit: "40" },
    vendor: { kind: "fixed", usedDollars: 5, limitDollars: 40 },
    expected: { used: 12.5, amount: 5, limit: 40, unlimited: false },
  },
  {
    name: "personal missing spend never acquires a fabricated zero",
    spend: {},
    hard: { hardLimit: 40 },
    vendor: { kind: "fixed", usedDollars: 0, limitDollars: 40 },
    expected: { limit: 40, unlimited: false },
  },
  {
    name: "personal explicit spend zero stays known",
    spend: { individualUsed: "0" },
    hard: { hardLimit: 40 },
    vendor: { kind: "fixed", usedDollars: 0, limitDollars: 40 },
    expected: { used: 0, amount: 0, limit: 40, unlimited: false },
  },
  {
    name: "personal own limit is used when hard request fails",
    spend: { individualLimit: "2000", individualUsed: 500 },
    vendor: { kind: "fixed", usedDollars: 5, limitDollars: 20 },
    expected: { used: 25, amount: 5, limit: 20, unlimited: false },
  },
  {
    name: "personal sentinel allows unlimited without a fabricated spend",
    spend: {},
    hard: { hardLimit: 2147483647 },
    vendor: { kind: "unlimited", usedDollars: 0 },
    expected: { unlimited: true },
  },
  {
    name: "personal hard disabled wins over positive individual limit",
    spend: { individualLimit: "2000", individualUsed: 500 },
    hard: { hardLimit: 40, noUsageBasedAllowed: true },
    vendor: { kind: "disabled", usedDollars: 5 },
  },
];

test("actual pinned Cursor hook and numeric correction agree on source precedence", async (t) => {
  const { CursorAuthPlugin, _internal } = await loadPatchedVendor("cursor/index.mjs");
  const { createQuotaFacts } = await import(new URL("./quota-facts.mjs", import.meta.url).href);
  const hooks = await CursorAuthPlugin();
  let current = scenarios[0]!;
  const server = createServer(async (req, res) => {
    for await (const _ of req) {
      /* Consume the synthetic quota POST body. */
    }
    const body = req.url?.endsWith("/GetCurrentPeriodUsage")
      ? { planUsage: { apiPercentUsed: 0 }, spendLimitUsage: current.spend }
      : req.url?.endsWith("/GetHardLimit")
        ? current.hard
        : undefined;
    res.writeHead(body ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify(body ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const nativeFetch = globalThis.fetch;
  const calls: string[] = [];
  let facts: ReturnType<typeof createQuotaFacts>;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, "https://api2.cursor.sh");
    assert.ok(
      ["GetCurrentPeriodUsage", "GetHardLimit", "GetPlanInfo"].some(
        (name) => url.pathname === "/aiserver.v1.DashboardService/" + name,
      ),
    );
    calls.push(url.pathname);
    const response = await nativeFetch(origin + url.pathname, {
      method: init?.method,
      body: init?.body,
      signal: init?.signal,
      headers: { "content-type": "application/json" },
    });
    return facts ? facts.observe(url.href, response) : response;
  });
  const grant = {
    type: "oauth",
    access: "fixture-cursor-token",
    refresh: "none",
    expires: Date.now() + 3600000,
  };
  for (const scenario of scenarios)
    await t.test(scenario.name, async () => {
      current = scenario;
      const selected = _internal.onDemandOf({ spendLimitUsage: current.spend }, current.hard);
      for (const [field, expected] of Object.entries(current.vendor))
        assert.equal(selected[field], expected, "fixed vendor " + field);
      facts = undefined;
      const before = calls.length;
      const raw = await hooks.auth.usage(async () => grant, { models: {} });
      assert.equal(raw.error, undefined);
      const vendorWindow = raw.windows.find((window: Window) => window.name === "On-demand");
      assert.equal(Boolean(vendorWindow), Boolean(current.expected));
      if (vendorWindow && selected.kind === "fixed")
        assert.equal(
          vendorWindow.used,
          Math.min(100, (100 * selected.usedDollars) / selected.limitDollars),
        );
      assert.deepEqual(
        calls
          .slice(before)
          .filter((path) => !path.endsWith("/GetPlanInfo"))
          .sort(),
        [
          "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
          "/aiserver.v1.DashboardService/GetHardLimit",
        ],
      );
      facts = createQuotaFacts("cursor");
      const correctedBefore = calls.length;
      const correctedRaw = await hooks.auth.usage(async () => grant, { models: {} });
      const original = structuredClone(correctedRaw);
      const corrected = facts.apply(correctedRaw);
      assert.deepEqual(correctedRaw, original);
      assert.equal(
        corrected.windows.find((window: Window) => window.name === "Cursor Models").used,
        undefined,
      );
      assert.equal(
        corrected.windows.find((window: Window) => window.name === "Other Models").used,
        0,
      );
      const window = corrected.windows.find((window: Window) => window.name === "On-demand");
      if (current.expected) {
        assert.ok(window);
        for (const field of ["used", "amount", "limit", "unlimited"] as const)
          assert.equal(window[field], current.expected[field], field);
        assert.equal(window.unit, "usd");
        if (
          current.expected.amount === undefined ||
          (!current.expected.unlimited && current.expected.limit === undefined) ||
          (current.spend.pooledRemaining !== undefined && current.spend.pooledUsed === undefined)
        )
          assert.equal(window.display, undefined);
      } else assert.equal(window, undefined);
      assert.deepEqual(
        calls
          .slice(correctedBefore)
          .filter((path) => !path.endsWith("/GetPlanInfo"))
          .sort(),
        [
          "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
          "/aiserver.v1.DashboardService/GetHardLimit",
        ],
      );
    });
});
