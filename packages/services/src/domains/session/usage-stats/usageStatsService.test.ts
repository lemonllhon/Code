import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Event } from "@lcode/rpc";
import type { AppUsageRange, AppUsageSnapshot } from "@lcode/shared";
import { V4_METHODS, v4UsageStatsParamsSchema } from "@lcode/shared/lcode-protocol-v4";
import { createUsageStatsService } from "./usageStatsService.js";
import { createLCodeAgentService } from "#src/domains/session/agent-host/lcodeAgentService.js";
import { LCodeAgentProcessManager } from "#src/domains/session/agent-host/lcodeAgentProcessManager.js";
import type { LCodeProtocolClient } from "#src/domains/session/agent-host/lcodeProtocolClient.js";
import { setDataBaseDir } from "#src/foundation/paths.js";

function emptySnapshot(range: AppUsageRange): AppUsageSnapshot {
  return {
    range,
    generatedAt: 1000,
    timeZone: "UTC",
    source: "agent-db",
    summary: {
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      cacheHitRate: 0,
      totalSessions: 0,
      totalTurns: 0,
      toolCallCount: 0,
      toolErrorRate: 0,
      modelErrorRate: 0,
      avgTimeToFirstTokenMs: null,
      avgTurnDurationMs: null,
      activeDays: 0,
      currentStreakDays: 0,
      longestSessionMs: 0,
      longestStreakDays: 0,
      peakDayTokens: 0,
      favoriteModel: null,
    },
    heatmap: { startDate: null, endDate: null, maxTokens: 0, weeks: [] },
    dailyModelUsage: [],
    models: [],
    tools: [],
  };
}

test("API aliases project after the real usage request and never alter its connection scope", async () => {
  const raw = emptySnapshot("all");
  raw.models = ["raw-a", "raw-b"].map((modelId) => ({
    modelId,
    totalTokens: 10,
    inputTokens: 8,
    outputTokens: 2,
    requestCount: 1,
    share: 0.5,
  }));
  raw.summary.totalTokens = 20;
  const calls: unknown[] = [];
  const usage = createUsageStatsService({
    lcodeAgentService: {
      getAppUsageStats: async (request) => {
        calls.push(request);
        return raw;
      },
    },
  });
  const snapshot = await usage.getAppUsageSnapshot({
    range: "all",
    timeZone: "UTC",
    connectionType: "api-key",
    modelAliases: { "raw-a": "display", "raw-b": "display" },
  });
  assert.deepEqual(calls, [{ range: "all", timeZone: "UTC", connectionType: "api-key" }]);
  assert.equal(snapshot.models.length, 1);
  assert.equal(snapshot.models[0]!.totalTokens, 20);
  assert.deepEqual(
    raw.models.map((row) => row.modelId),
    ["raw-a", "raw-b"],
  );
});

test("API-only scope survives UsageStatsService and the real Host V4 request boundary", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-api-usage-"));
  setDataBaseDir(dir);
  const calls: unknown[] = [];
  const client = {
    isDisposed: false,
    onNotification: Event.None,
    onRequest: Event.None,
    onClose: Event.None,
    request: async (method: string, input: unknown, schema: { parse(value: unknown): unknown }) => {
      assert.equal(method, V4_METHODS.usageStats);
      const params = v4UsageStatsParamsSchema.parse(input);
      calls.push(params);
      return schema.parse(emptySnapshot(params.range));
    },
  } as unknown as LCodeProtocolClient;
  t.mock.method(LCodeAgentProcessManager.prototype, "getExistingClient", () => client);
  t.mock.method(LCodeAgentProcessManager.prototype, "getRuntimeIdentity", async () => null);
  t.mock.method(LCodeAgentProcessManager.prototype, "getClient", async () =>
    assert.fail("statistics must not start an Agent"),
  );
  const agent = createLCodeAgentService();
  t.after(async () => {
    await agent.disposeAllAndWait();
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  });
  await agent.getWorkspaceRuntimeIdentity({ workspacePath: dir });
  const usage = createUsageStatsService({
    lcodeAgentService: agent,
  });
  for (const range of ["7d", "all"] as const) {
    assert.deepEqual(
      await usage.getAppUsageSnapshot({ range, timeZone: "UTC", connectionType: "api-key" }),
      emptySnapshot(range),
    );
  }
  assert.deepEqual(calls, [
    { range: "7d", timeZone: "UTC", connectionType: "api-key" },
    { range: "all", timeZone: "UTC", connectionType: "api-key" },
  ]);
});
