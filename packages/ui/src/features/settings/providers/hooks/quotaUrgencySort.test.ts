import assert from "node:assert/strict";
import test from "node:test";
import type {
  ProviderAccount,
  ProviderAccountQuotaWindow,
  ProviderApiKeyQuota,
} from "@lcode/shared";
import {
  sortApiKeyQuotasByUrgency,
  sortQuotaAccountsByUrgency,
  sortQuotaWindowsByUrgency,
} from "./quotaUrgencySort.js";

test("X01 quotaUrgencySort prioritizes low remaining %, expiring/expired accounts, and depleted/error API keys", () => {
  const windows: ProviderAccountQuotaWindow[] = [
    { id: "w-high", name: "Weekly", remainingPercent: 85, resetAt: "2026-12-25T00:00:00Z" },
    { id: "w-low-late", name: "5h", remainingPercent: 10, resetAt: "2026-12-20T00:00:00Z" },
    { id: "w-low-soon", name: "5h-fast", remainingPercent: 10, resetAt: "2026-12-19T06:00:00Z" },
  ];
  assert.deepEqual(
    sortQuotaWindowsByUrgency(windows).map((w) => w.id),
    ["w-low-soon", "w-low-late", "w-high"],
  );

  const now = Date.parse("2026-12-19T00:00:00Z");
  const accounts = [
    { connectionId: "a-ok", enabled: true, authorizationStatus: "authorized" },
    {
      connectionId: "a-expiring",
      enabled: true,
      authorizationStatus: "authorized",
      signInExpiresAt: "2026-12-21T00:00:00Z",
    },
    { connectionId: "a-expired", enabled: true, authorizationStatus: "expired" },
  ] as unknown as ProviderAccount[];
  assert.deepEqual(
    sortQuotaAccountsByUrgency(accounts, now).map((a) => a.connectionId),
    ["a-expired", "a-expiring", "a-ok"],
  );

  const apiItems = [
    { keyId: "k-healthy", status: "ready", limit: 100, remaining: 90, balance: 90 },
    { keyId: "k-low", status: "ready", limit: 100, remaining: 5, balance: 5 },
    { keyId: "k-err", status: "error", error: "request_failed" },
  ] as unknown as ProviderApiKeyQuota[];
  assert.deepEqual(
    sortApiKeyQuotasByUrgency(apiItems).map((k) => k.keyId),
    ["k-err", "k-low", "k-healthy"],
  );
});
