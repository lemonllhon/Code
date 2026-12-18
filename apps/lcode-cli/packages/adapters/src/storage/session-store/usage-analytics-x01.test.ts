import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { SessionId } from "@lcode/contracts";
import { SQLITE_MIGRATIONS } from "./migrations.js";
import { recordModelUsage, queryAppUsage, queryTaskUsage } from "./repositories/usage.js";
import { queryProviderUsage } from "./repositories/provider-usage-query.js";
import {
  clampUsageTimestamp,
  computeNearestRankPercentile,
} from "./repositories/usage-analytics-query.js";

test("X01 computeNearestRankPercentile and clampUsageTimestamp enforce exact math and future skew guard", () => {
  assert.equal(computeNearestRankPercentile([900, 100, 300, 400, 200], 50), 300);
  assert.equal(computeNearestRankPercentile([900, 100, 300, 400, 200], 90), 900);
  assert.equal(computeNearestRankPercentile([], 50), null);

  const now = 1_700_000_000_000;
  assert.equal(clampUsageTimestamp(now - 5_000, now), now - 5_000);
  assert.equal(clampUsageTimestamp(now + 10 * 86_400_000, now), now);
});

test("X01 queryAppUsage & queryProviderUsage normalize model ID case, compute TTFT P50/P90 & 7x24 matrix, and guard future timestamps", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "create table schema_migration(id text primary key, checksum text not null, app_version text not null, time_applied integer not null)",
    );
    for (const migration of SQLITE_MIGRATIONS) db.exec(migration.sql);
    db.exec(
      "insert into session(id,project_id,slug,directory,title,version,time_created,time_updated) values('sess-x01','project','slug','dir','title','1',1000,1000),('sess-clamped','project','slug2','dir','title2','1',1000,1000)",
    );
    const now = Date.now();
    // 固定落在某天 UTC 14:00 便于验证 7×24 矩阵峰值小时
    const baseHour = Math.floor((now - 2 * 86_400_000) / 86_400_000) * 86_400_000 + 14 * 3_600_000;
    const samples = [
      { id: "r1", modelId: "Claude-Sonnet-4", ttft: 100, tokens: 1000, ts: baseHour },
      { id: "r2", modelId: "claude-sonnet-4", ttft: 200, tokens: 2000, ts: baseHour + 1_000 },
      { id: "r3", modelId: "CLAUDE-SONNET-4 ", ttft: 300, tokens: 3000, ts: baseHour + 2_000 },
      { id: "r4", modelId: "claude-sonnet-4", ttft: 400, tokens: 4000, ts: baseHour + 3_000 },
      { id: "r5", modelId: "claude-sonnet-4", ttft: 900, tokens: 5000, ts: baseHour + 4_000 },
    ];
    for (const s of samples) {
      await recordModelUsage(db, {
        id: s.id,
        logicalRequestId: s.id,
        attemptIndex: 0,
        sessionID: "sess-x01" as SessionId,
        querySource: "main_turn",
        providerId: "anthropic",
        modelId: s.modelId,
        status: "completed",
        startedAt: s.ts,
        timeToFirstTokenMs: s.ttft,
        inputTokens: s.tokens,
        outputTokens: 100,
        computedTotalTokens: s.tokens + 100,
        usageKnown: true,
      });
    }

    // 写入一条远未来异常记录，验证写入钳位 + 直接 SQL 注入未来行在 queryTaskUsage 中被过滤
    const farFutureTs = now + 30 * 86_400_000;
    await recordModelUsage(db, {
      id: "r-future-clamped",
      logicalRequestId: "r-future-clamped",
      attemptIndex: 0,
      sessionID: "sess-clamped" as SessionId,
      querySource: "main_turn",
      providerId: "anthropic",
      modelId: "claude-sonnet-4",
      status: "completed",
      startedAt: farFutureTs,
      inputTokens: 100,
      outputTokens: 10,
      computedTotalTokens: 110,
      usageKnown: true,
    });
    const storedClamped = db
      .prepare("select started_at as startedAt from model_usage where id = ?")
      .get("r-future-clamped") as { startedAt: number };
    assert.ok(
      storedClamped.startedAt <= Date.now() + 5_000,
      "write-time future timestamp must be clamped",
    );

    // 模拟历史旧库中已存在的远未来坏行，验证 queryTaskUsage 排除未来记录
    db.prepare(
      `insert into model_usage (
         id, logical_request_id, attempt_index, session_id, query_source,
         provider_id, model_id, status, started_at, input_tokens, output_tokens,
         computed_total_tokens, usage_known
       ) values (?, ?, 0, ?, 'main_turn', 'anthropic', 'claude-sonnet-4', 'completed', ?, 99999, 1, 100000, 1)`,
    ).run("r-raw-future", "r-raw-future", "sess-x01", farFutureTs);

    const taskUsage = await queryTaskUsage(db, { sessionID: "sess-x01" as SessionId });
    assert.equal(taskUsage.modelRequestCount, 5);
    assert.ok(
      taskUsage.totalTokens < 50_000,
      "future-dated raw row must be excluded from queryTaskUsage",
    );

    const appUsage = await queryAppUsage(db, {
      since: baseHour - 3_600_000,
      until: now + 60_000,
      tzOffsetMs: 0,
    });
    assert.equal(appUsage.models.length, 1, "case variants must aggregate into a single model row");
    assert.equal(appUsage.models[0]!.requestCount, 6);
    assert.equal(appUsage.models[0]!.ttftP50Ms, 300);
    assert.equal(appUsage.models[0]!.ttftP90Ms, 900);
    assert.ok(appUsage.hourlyActivity);
    assert.equal(appUsage.hourlyActivity.peakHour, 14);
    assert.equal(appUsage.hourlyActivity.maxCount, 5);

    const providerUsage = await queryProviderUsage(db, {
      range: "7d",
      connectionType: "all",
      since: baseHour - 3_600_000,
      until: now + 10_000,
      timeZone: "UTC",
      limit: 20,
      offset: 0,
    });
    assert.equal(providerUsage.models.length, 1);
    assert.equal(providerUsage.models[0]!.ttftP50Ms, 300);
    assert.equal(providerUsage.models[0]!.ttftP90Ms, 900);
  } finally {
    db.close();
  }
});
