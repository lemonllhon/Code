import assert from "node:assert/strict";
import test from "node:test";
import { createQuotaFacts } from "./quota-facts.mjs";

const base = "https://api2.cursor.sh/aiserver.v1.DashboardService/";
const rawWindow = (name) => ({
  name,
  used: 0,
  amount: 999,
  limit: 999,
  unlimited: true,
  unit: "tokens",
  display: "invented fixture quantity",
});
async function reading(spendLimitUsage, hard, planUsage = {}) {
  const facts = createQuotaFacts("cursor");
  await facts
    .observe(
      new Request(base + "GetCurrentPeriodUsage"),
      Response.json({ planUsage, spendLimitUsage }),
    )
    .json();
  if (hard !== undefined) await facts.observe(base + "GetHardLimit", Response.json(hard)).text();
  return facts.apply({ windows: [rawWindow("On-demand")] }).windows[0];
}
function numeric(window, expected) {
  for (const field of ["used", "amount", "limit", "unlimited"])
    assert.equal(window[field], expected[field], field);
  assert.equal(window.unit, "usd");
  if (expected.amount === undefined || (!expected.unlimited && expected.limit === undefined))
    assert.equal(window.display, undefined);
}

for (const hard of [undefined, { hardLimit: 20 }, { hardLimit: 2147483647 }])
  test(`Cursor team finite pool uses pooled cents with hard ${hard?.hardLimit ?? "unavailable"}`, async () => {
    numeric(
      await reading(
        { limitType: "team", individualUsed: "300", pooledLimit: "50000", pooledUsed: "12500" },
        hard,
      ),
      { used: 25, amount: 125, limit: 500, unlimited: false },
    );
  });

for (const hard of [undefined, { hardLimit: 0 }, { hardLimit: 5, noUsageBasedAllowed: true }])
  test(`Cursor team own limit precedes pool and hard ${JSON.stringify(hard)}`, async () => {
    numeric(
      await reading(
        {
          limitType: "team",
          individualLimit: "2000",
          individualUsed: "500",
          pooledLimit: "100000",
          pooledUsed: "99000",
        },
        hard,
      ),
      { used: 25, amount: 5, limit: 20, unlimited: false },
    );
  });

test("Cursor explicit team own zero disables instead of selecting a pool or unlimited", async () => {
  numeric(
    await reading(
      { limitType: "team", individualLimit: "0", pooledLimit: "50000", pooledUsed: 12500 },
      { hardLimit: 2147483647 },
    ),
    { limit: 0, unlimited: false },
  );
});

for (const hard of [{ hardLimit: "0" }, { hardLimit: 100, noUsageBasedAllowed: true }])
  test(`Cursor team hard disablement precedes finite pool ${JSON.stringify(hard)}`, async () => {
    numeric(await reading({ limitType: "team", pooledLimit: "50000", pooledUsed: 12500 }, hard), {
      limit: 0,
      unlimited: false,
    });
  });

test("Cursor pooledRemaining derives only same-pool usage and pooledUsed has priority", async () => {
  for (const [extra, expected] of [
    [{ pooledRemaining: "37500" }, { used: 25, amount: 125 }],
    [{ pooledRemaining: "0" }, { used: 100, amount: 500 }],
    [
      { pooledUsed: "0", pooledRemaining: "0" },
      { used: 0, amount: 0 },
    ],
    [
      { pooledUsed: "12500", pooledRemaining: "0" },
      { used: 25, amount: 125 },
    ],
  ]) {
    const window = await reading(
      { limitType: "team", individualUsed: "700", pooledLimit: "50000", ...extra },
      { hardLimit: 20 },
    );
    numeric(window, { ...expected, limit: 500, unlimited: false });
    if (extra.pooledUsed === undefined) assert.equal(window.display, undefined);
  }
});

test("Cursor finite pool with no usable usage retains its limit without individual spend", async () => {
  for (const extra of [
    {},
    { pooledUsed: null },
    { pooledRemaining: "50001" },
    { pooledUsed: "-1", pooledRemaining: "-1" },
    { pooledUsed: "Infinity", pooledRemaining: "NaN" },
  ])
    numeric(
      await reading(
        { limitType: "team", individualUsed: "700", pooledLimit: "50000", ...extra },
        { hardLimit: 20 },
      ),
      { limit: 500, unlimited: false },
    );
});

test("Cursor exhausted pool and over-limit usage remain finite and capped", async () => {
  for (const pooledUsed of ["50000", "60000"])
    numeric(
      await reading({ limitType: "team", pooledLimit: "50000", pooledUsed }, { hardLimit: 20 }),
      { used: 100, amount: Number(pooledUsed) / 100, limit: 500, unlimited: false },
    );
});

test("Cursor no finite pool is unlimited only with explicit zero and a usable hard limit", async () => {
  numeric(
    await reading(
      { limitType: "team", individualUsed: "300", pooledLimit: "0" },
      { hardLimit: 20 },
    ),
    { amount: 3, unlimited: true },
  );
  numeric(await reading({ limitType: "team", pooledLimit: 0 }, { hardLimit: 20 }), {
    unlimited: true,
  });
  numeric(await reading({ limitType: "team", individualUsed: 300, pooledLimit: "0" }), {
    amount: 3,
    unlimited: false,
  });
});

test("Cursor missing or invalid pool limits never imply unlimited", async () => {
  for (const pooledLimit of [undefined, null, "", false, "NaN", "Infinity", "9".repeat(400), -1])
    numeric(
      await reading({ limitType: "team", individualUsed: 300, pooledLimit }, { hardLimit: 20 }),
      { amount: 3, unlimited: false },
    );
});

test("Cursor invalid explicit team own limit cannot fall through to the pool", async () => {
  for (const individualLimit of [null, "", false, "NaN", "Infinity", "9".repeat(400), -1])
    numeric(
      await reading(
        {
          limitType: "team",
          individualLimit,
          individualUsed: 300,
          pooledLimit: "50000",
          pooledUsed: 12500,
        },
        { hardLimit: 2147483647 },
      ),
      { amount: 3, unlimited: false },
    );
});

test("Cursor personal fallback uses own cents only when hard limit is unavailable", async () => {
  numeric(await reading({ individualLimit: "2000", individualUsed: "500" }), {
    used: 25,
    amount: 5,
    limit: 20,
    unlimited: false,
  });
  numeric(await reading({ individualLimit: "0" }), { limit: 0, unlimited: false });
  numeric(await reading({ individualUsed: "500" }), { amount: 5, unlimited: false });
});

test("Cursor personal hard dollars override own cents including own zero", async () => {
  for (const individualLimit of ["0", "2000"])
    numeric(await reading({ individualLimit, individualUsed: "500" }, { hardLimit: "40" }), {
      used: 12.5,
      amount: 5,
      limit: 40,
      unlimited: false,
    });
});

for (const hard of [{ hardLimit: 0 }, { hardLimit: 40, noUsageBasedAllowed: true }])
  test(`Cursor personal hard disablement overrides own ${JSON.stringify(hard)}`, async () => {
    numeric(await reading({ individualLimit: "2000" }, hard), { limit: 0, unlimited: false });
  });

test("Cursor personal unlimited sentinel retains only explicitly reported spend", async () => {
  for (const individualUsed of [undefined, "0", "500"])
    numeric(await reading({ individualLimit: 0, individualUsed }, { hardLimit: "2147483647" }), {
      amount: individualUsed === undefined ? undefined : Number(individualUsed) / 100,
      unlimited: true,
    });
});

test("Cursor personal missing spend preserves a known hard limit without fabricated zero", async () => {
  for (const individualUsed of [undefined, null, false, "", -1, "NaN", "Infinity", "9".repeat(400)])
    numeric(await reading({ individualUsed }, { hardLimit: 40 }), {
      limit: 40,
      unlimited: false,
    });
  numeric(await reading({ individualUsed: "0" }, { hardLimit: 40 }), {
    used: 0,
    amount: 0,
    limit: 40,
    unlimited: false,
  });
});

test("Cursor invalid hard replies cannot resurrect own limits or authorize a pool", async () => {
  for (const hardLimit of [undefined, null, false, "", -1, "NaN", "Infinity", "9".repeat(400)]) {
    const hard = { hardLimit };
    numeric(await reading({ individualLimit: 2000, individualUsed: 500 }, hard), {
      amount: 5,
      unlimited: false,
    });
    numeric(await reading({ limitType: "team", individualUsed: 500, pooledLimit: "0" }, hard), {
      amount: 5,
      unlimited: false,
    });
  }
});

test("Cursor very large finite pool stays finite without percentage overflow", async () => {
  numeric(
    await reading(
      { limitType: "team", pooledLimit: Number.MAX_VALUE, pooledUsed: Number.MAX_VALUE / 2 },
      { hardLimit: 20 },
    ),
    {
      used: 50,
      amount: Number.MAX_VALUE / 2 / 100,
      limit: Number.MAX_VALUE / 100,
      unlimited: false,
    },
  );
});

test("Cursor personal pool percentages distinguish explicit zero from missing and invalid", async () => {
  for (const value of [undefined, null, false, "", "0", -1, "NaN", "Infinity", 0, 50, 150]) {
    const facts = createQuotaFacts("cursor");
    await facts
      .observe(
        base + "GetCurrentPeriodUsage",
        Response.json({
          planUsage: { autoPercentUsed: value, apiPercentUsed: 0 },
          spendLimitUsage: {},
        }),
      )
      .text();
    const raw = {
      windows: [
        { name: "Cursor Models", used: 0 },
        { name: "Other Models", used: 0 },
        { name: "Total", used: 0 },
      ],
    };
    const out = facts.apply(raw);
    assert.equal(
      out.windows[0].used,
      typeof value === "number" && value >= 0 ? Math.min(100, value) : undefined,
    );
    assert.equal(out.windows[1].used, 0);
    assert.equal(out.windows[2].used, undefined);
    assert.equal(raw.windows[0].used, 0);
  }
});

test("Cursor facts require exact quota routes and leave observed bodies and input windows intact", async () => {
  const raw = { windows: [rawWindow("On-demand")] };
  const original = structuredClone(raw);
  for (const input of [
    "http://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
    "https://other.invalid/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
    base + "GetCurrentPeriodUsage/extra",
    base + "GetHardLimit/extra",
    base + "GetPlanInfo",
  ]) {
    const facts = createQuotaFacts("cursor");
    await facts
      .observe(input, Response.json({ spendLimitUsage: { individualLimit: 0 }, hardLimit: 0 }))
      .json();
    assert.deepEqual(facts.apply(raw), original);
  }
  const facts = createQuotaFacts("cursor");
  const body = {
    planUsage: { autoPercentUsed: 0 },
    spendLimitUsage: { individualUsed: 500 },
    privateField: "not-a-fact",
  };
  const response = facts.observe(base + "GetCurrentPeriodUsage", Response.json(body));
  assert.deepEqual(await response.clone().json(), body);
  assert.deepEqual(await response.text(), JSON.stringify(body));
  await facts
    .observe(base + "GetHardLimit", Response.json({ hardLimit: 40 }, { status: 503 }))
    .json();
  const result = facts.apply(raw);
  assert.equal(result.windows[0].limit, undefined);
  assert.equal(JSON.stringify(result).includes("not-a-fact"), false);
  assert.deepEqual(raw, original);
  assert.deepEqual(createQuotaFacts("cursor").apply(raw), original);
});
