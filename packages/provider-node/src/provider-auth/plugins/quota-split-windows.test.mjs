import assert from "node:assert/strict";
import test from "node:test";
import { createQuotaFacts } from "./quota-facts.mjs";

async function reading(channel, url, body, output, method = "json") {
  const facts = createQuotaFacts(channel);
  const response = facts.observe(url, Response.json(body));
  await response[method]();
  return facts.apply(output);
}
const window = (name, extra = {}) => ({ name, used: 0, ...extra });

test("WorkBuddy split plan and gift windows cannot be overwritten by an aggregate", async () => {
  for (const missing of [false, true]) {
    const result = await reading(
      "workbuddy-ai",
      "https://www.workbuddy.ai/billing/meter/get-user-resource-summary",
      {
        data: {
          Packages: [
            { CycleTotalCapacity: 100, CycleUsedCapacity: 10 },
            { CycleTotalCapacity: 900, ...(missing ? {} : { CycleUsedCapacity: 900 }) },
          ],
        },
      },
      {
        windows: [
          window("Credits", { amount: 10, limit: 100 }),
          window("Extra credits", { amount: 900, limit: 900, aside: true }),
        ],
      },
    );
    assert.equal(result.windows[0].amount, missing ? undefined : 10);
    assert.equal(result.windows[0].limit, missing ? undefined : 100);
    assert.equal(result.windows[1].amount, missing ? undefined : 900);
    assert.equal(result.windows[1].limit, missing ? undefined : 900);
    assert.equal(result.windows[1].aside, true);
  }
});

test("Kiro bonus windows do not receive the next allowance's numeric patch", async () => {
  const result = await reading(
    "kiro",
    "https://management.us-east-1.kiro.dev/Get-Usage-Limits",
    {
      usageBreakdownList: [
        {
          currentUsageWithPrecision: 10,
          usageLimitWithPrecision: 100,
          bonuses: [{ status: "ACTIVE", currentUsage: 1, usageLimit: 5 }],
        },
        { currentUsageWithPrecision: 20, usageLimitWithPrecision: 200 },
      ],
    },
    { windows: [window("First"), window("Gift"), window("Second")] },
  );
  assert.deepEqual(
    result.windows.map((v) => [v.amount, v.limit]),
    [
      [10, 100],
      [1, 5],
      [20, 200],
    ],
  );
});
