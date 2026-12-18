import assert from "node:assert/strict";
import test from "node:test";
import type { ProviderAccount, ProviderAccountQuota } from "@lcode/shared";
import { computeSignInDaysRemaining, sumDeduplicatedOAuthCredits } from "./providerQuotaCredits.js";

function entry(
  connectionId: string,
  quota: Partial<ProviderAccountQuota>,
  enabled = true,
): { account: ProviderAccount; quota: ProviderAccountQuota } {
  return {
    account: {
      connectionId,
      channelId: "codex",
      displayName: connectionId,
      enabled,
      status: "ready",
      models: [],
    },
    quota: {
      connectionId,
      channelId: "codex",
      source: "upstream",
      status: "ready",
      windows: [],
      stale: false,
      ...quota,
    },
  };
}

test("sumDeduplicatedOAuthCredits counts shared workspace creditsPool once using newest checkedAt", () => {
  const result = sumDeduplicatedOAuthCredits([
    entry("seat-1", {
      creditsPool: "codex-pool-abc",
      balance: "16000 credits",
      checkedAt: "2026-12-18T10:00:00.000Z",
      windows: [{ id: "credits", name: "Credits", remaining: 16000, kind: "informational" }],
    }),
    entry("seat-2", {
      creditsPool: "codex-pool-abc",
      balance: "16723.7 credits",
      checkedAt: "2026-12-18T11:00:00.000Z",
      windows: [{ id: "credits", name: "Credits", remaining: 16723.7, kind: "informational" }],
    }),
    entry("solo", {
      balance: "500 credits",
      windows: [{ id: "credits", name: "Credits", remaining: 500, kind: "informational" }],
    }),
    entry(
      "disabled",
      {
        balance: "9999 credits",
        windows: [{ id: "credits", name: "Credits", remaining: 9999, kind: "informational" }],
      },
      false,
    ),
  ]);
  assert.deepEqual(result, { total: 17223.7, sharedPools: 1 });
  assert.equal(sumDeduplicatedOAuthCredits([]), null);
});

test("computeSignInDaysRemaining handles future days, expired timestamps, and invalid inputs", () => {
  const now = Date.parse("2026-12-18T12:00:00.000Z");
  assert.equal(computeSignInDaysRemaining("2026-12-21T16:00:00.000Z", now), 4);
  assert.equal(computeSignInDaysRemaining("2026-12-18T11:00:00.000Z", now), 0);
  assert.equal(computeSignInDaysRemaining(undefined, now), null);
  assert.equal(computeSignInDaysRemaining("not-a-date", now), null);
});
