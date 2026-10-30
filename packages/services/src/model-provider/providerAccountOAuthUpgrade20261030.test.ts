import assert from "node:assert/strict";
import test from "node:test";
import { normalizeProviderAccountQuota } from "./providerAccountQuotaNormalization.js";

for (const name of ["Weekly", "Monthly", "Included", "Enterprise", "Cursor Models"])
  for (const onDemand of [true, false])
    test(`Cursor ${name} follows executable billing path (${onDemand})`, () => {
      const result = normalizeProviderAccountQuota(
        "cursor",
        {
          windows: [
            { name, used: 100, aside: onDemand, billingRole: "included", kind: "limit" },
            {
              name: "On-demand",
              amount: 1,
              limit: 10,
              used: 10,
              unit: "USD",
              billingRole: "on-demand",
              ...(onDemand ? {} : { aside: true }),
            },
          ],
        },
        Date.now(),
      );
      assert.equal(result.windows[0]!.kind === "informational", onDemand);
      assert.equal(result.windows[1]!.kind === "informational", !onDemand);
      if (onDemand) assert.equal(result.windows[1]!.remaining, 9);
    });

test("unknown Cursor aside still enforces its own cap", () => {
  const result = normalizeProviderAccountQuota(
    "cursor",
    { windows: [{ name: "Unknown", used: 100, aside: true }] },
    Date.now(),
  );
  assert.notEqual(result.windows[0]!.kind, "informational");
});
