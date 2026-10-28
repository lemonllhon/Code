import assert from "node:assert/strict";
import test from "node:test";
import { createQuotaFacts } from "./quota-facts.mjs";

test("WorkBuddy wallet numeric strings and explicit zero survive while invalid balances stay unknown", async () => {
  for (const balance of ["42", "0", 42, 0, false, -1, "invalid"]) {
    const facts = createQuotaFacts("workbuddy");
    const response = facts.observe(
      "https://copilot.tencent.com/billing/meter/get-user-resource-summary",
      Response.json({ code: 0, data: { Packages: [{ CycleRemainCapacity: balance }] } }),
    );
    await response.json();
    const output = facts.apply({
      windows: [{ name: "Prepaid credits", balance: 0, unit: "credits" }],
    });
    const expected =
      typeof balance === "string" && /^\d+$/.test(balance)
        ? Number(balance)
        : typeof balance === "number" && balance >= 0
          ? balance
          : undefined;
    assert.equal(output.windows[0].balance, expected);
    assert.equal(output.windows[0].limit, undefined);
  }
});
