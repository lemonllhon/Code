import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProviderAccountQuota as normalize } from "./providerAccountQuotaNormalization.js";
import { providerAccountQuotaSchema } from "@lcode/shared";

const now = Date.parse("2026-10-28T00:00:00Z");
test("Qoder authoritative total replaces only its sequential same-unit component pools", () => {
  const reading = normalize(
    "qoder",
    {
      windows: [
        { name: "Total credits", used: 50, display: "100 / 200 credits" },
        { name: "Credits", used: 100, display: "100 / 100 credits", aside: true },
        { name: "Add-on credits", used: 0, display: "0 / 100 credits", aside: true },
        { name: "Dedicated credits", used: 100 },
      ],
    },
    now,
  );
  assert.equal(reading.windows[0]?.kind === "informational", false);
  assert.equal(reading.windows[1]?.kind, "informational");
  assert.equal(reading.windows[2]?.kind, "informational");
  assert.notEqual(reading.windows[3]?.kind, "informational");
  const separate = normalize(
    "qoder",
    { windows: [{ name: "Credits", used: 100, aside: true }] },
    now,
  );
  assert.notEqual(separate.windows[0]?.kind, "informational");
});
for (const channel of ["workbuddy", "workbuddy-ai"])
  for (const balance of [0, 42])
    test(`${channel} preserves numeric wallet ${balance} without an invented denominator`, () => {
      const reading = normalize(
        channel,
        {
          windows: [
            {
              name: "Prepaid credits",
              balance,
              unit: "credits",
              display: `${balance} credits`,
              runsOutAt: "2026-11-01T00:00:00Z",
              runsOut: 12,
            },
          ],
        },
        now,
      );
      const window = reading.windows[0]!;
      assert.equal(window.remaining, balance);
      assert.equal(window.limit, undefined);
      assert.equal(window.usedPercent, undefined);
      assert.equal(window.expiringAt, "2026-11-01T00:00:00.000Z");
      assert.equal(window.expiresAt, undefined);
      assert.equal(window.expiringAmount, 12);
      assert.equal(reading.partial, undefined);
      providerAccountQuotaSchema.parse({
        ...reading,
        connectionId: "fixture",
        source: "upstream",
        stale: false,
      });
    });
test("missing wallet remains unknown and arbitrary channels cannot use display hints as numeric facts", () => {
  assert.equal(
    normalize("workbuddy", { windows: [{ name: "Prepaid credits", display: "42 credits" }] }, now)
      .windows[0]?.remaining,
    undefined,
  );
  assert.equal(
    normalize("fixture", { windows: [{ name: "Wallet", balance: 42 }] }, now).windows[0]?.remaining,
    undefined,
  );
});
