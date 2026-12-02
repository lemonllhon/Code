import assert from "node:assert/strict";
import test from "node:test";
import { providerAccountQuotaWindowSchema, type ProviderUsageSnapshot } from "@lcode/shared";
import { readWorkBuddyUsageObservation } from "./providerAccountUsageObservation.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

const id = "00000000-0000-4000-8000-000000000001";
const account: StoredAccount = {
  connectionId: id,
  channelId: "workbuddy-ai",
  displayName: "fixture",
  enabled: true,
  generation: 1,
  grant: { type: "oauth" },
  models: [],
};
const metrics = {
  requestCount: 2,
  successCount: 1,
  errorCount: 1,
  cancelledCount: 0,
  retryCount: 0,
  knownUsageRequests: 1,
  totalTokens: 110,
  inputTokens: 100,
  outputTokens: 10,
  reasoningTokens: 0,
  cacheReadTokens: 80,
  cacheWriteTokens: 0,
  cacheHitRate: 0.8,
  avgDurationMs: 1,
  avgTimeToFirstTokenMs: 1,
};
function snapshot(modelId: string): ProviderUsageSnapshot {
  return {
    source: "agent-db",
    range: "24h",
    generatedAt: 86400_000,
    since: 0,
    until: 86400_000,
    timeZone: "UTC",
    retentionDays: 30,
    summary: metrics,
    daily: [],
    providers: [],
    accounts: [],
    requests: [],
    totalRequests: 2,
    offset: 0,
    limit: 1,
    models: [
      {
        ...metrics,
        providerId: "oauth:workbuddy-ai",
        authChannelId: "workbuddy-ai",
        accountConnectionId: id,
        modelId,
      },
      {
        ...metrics,
        providerId: "oauth:workbuddy-ai",
        authChannelId: "workbuddy-ai",
        accountConnectionId: "00000000-0000-4000-8000-000000000002",
        modelId,
      },
    ],
  };
}
test("WorkBuddy free usage is isolated by UUID, includes cache once and remains informational with incomplete coverage", async () => {
  const queries: unknown[] = [];
  const window = await readWorkBuddyUsageObservation(
    account,
    async (query) => {
      queries.push(query);
      return snapshot(query.modelId!);
    },
    new AbortController().signal,
  );
  assert.equal(queries.length, 2);
  assert.equal(window!.used, 220);
  assert.equal(window!.kind, "informational");
  assert.equal(window!.remaining, undefined);
  assert.equal(window!.resetAt, undefined);
  assert.equal(window!.provenance!.knownRequests, 2);
  assert.equal(window!.provenance!.totalRequests, 4);
  assert.deepEqual(providerAccountQuotaWindowSchema.parse(window), window);
});
test("missing or cancelled usage never becomes a vendor allowance", async () => {
  const signal = new AbortController();
  assert.equal(
    await readWorkBuddyUsageObservation(
      account,
      async () => {
        throw new Error("unavailable");
      },
      signal.signal,
    ),
    undefined,
  );
  signal.abort();
  await assert.rejects(
    readWorkBuddyUsageObservation(
      account,
      async (query) => snapshot(query.modelId!),
      signal.signal,
    ),
    { name: "AbortError" },
  );
});

test("WorkBuddy China counts only this connection and this channel for its local observation", async () => {
  const window = await readWorkBuddyUsageObservation(
    { ...account, channelId: "workbuddy" },
    async (query) => {
      assert.equal(query.providerId, "oauth:workbuddy");
      const data = snapshot(query.modelId!);
      return {
        ...data,
        models: [
          ...data.models,
          ...data.models.map((m) => ({
            ...m,
            providerId: "oauth:workbuddy",
            authChannelId: "workbuddy",
          })),
        ],
      };
    },
    new AbortController().signal,
  );
  assert.equal(window?.used, 220);
  assert.equal(window?.kind, "informational");
});
