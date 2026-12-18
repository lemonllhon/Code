import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { AppUsageSnapshot } from "@lcode/shared";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import {
  buildSafeCodingDailyCardData,
  renderCodingDailyCardToContext,
  sanitizeShareModelLabel,
  type Canvas2DLikeContext,
} from "./codingDailyShareCard.js";
import { UsageHourlyHeatmap } from "./UsageHourlyHeatmap.js";

function makeSnapshot(): AppUsageSnapshot {
  const matrix = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  matrix[2]![14] = 12;
  return {
    range: "7d",
    generatedAt: Date.UTC(2026, 11, 18, 10, 0, 0),
    timeZone: "UTC",
    source: "agent-db",
    summary: {
      totalTokens: 1_450_000,
      inputTokens: 1_000_000,
      outputTokens: 450_000,
      reasoningTokens: 100_000,
      cacheCreationTokens: 100_000,
      cacheReadTokens: 650_000,
      cacheHitRate: 0.65,
      totalSessions: 14,
      totalTurns: 92,
      toolCallCount: 210,
      toolErrorRate: 0.02,
      modelErrorRate: 0.01,
      avgTimeToFirstTokenMs: 420,
      avgTurnDurationMs: 3200,
      activeDays: 6,
      currentStreakDays: 4,
      longestSessionMs: 900_000,
      longestStreakDays: 6,
      peakDayTokens: 400_000,
      favoriteModel: { modelId: "claude-sonnet-4", totalTokens: 900_000, share: 0.62 },
    },
    heatmap: { startDate: "2026-12-12", endDate: "2026-12-18", maxTokens: 400_000, weeks: [] },
    hourlyActivity: { matrix, maxCount: 12, peakWeekday: 2, peakHour: 14 },
    dailyModelUsage: [],
    models: [
      {
        modelId: "claude-sonnet-4",
        totalTokens: 900_000,
        inputTokens: 600_000,
        outputTokens: 300_000,
        requestCount: 40,
        share: 0.62,
        ttftP50Ms: 320,
        ttftP90Ms: 780,
      },
      {
        modelId: "user@corp.example/sk-secret-key-999999",
        totalTokens: 200_000,
        inputTokens: 150_000,
        outputTokens: 50_000,
        requestCount: 8,
        share: 0.14,
        ttftP50Ms: 510,
        ttftP90Ms: 990,
      },
    ],
    tools: [],
  };
}

test("X01 codingDailyShareCard enforces strict zero-plaintext allowlist and renders daily & receipt themes via Canvas", () => {
  assert.equal(sanitizeShareModelLabel("claude-sonnet-4.5"), "claude-sonnet-4.5");
  assert.equal(sanitizeShareModelLabel("user@corp.example"), "model");
  assert.equal(sanitizeShareModelLabel("C:\\Users\\demo\\secret"), "model");
  assert.equal(sanitizeShareModelLabel("sk-1234567890abcdef"), "model");

  const safeData = buildSafeCodingDailyCardData(makeSnapshot());
  assert.equal(safeData.totalTokensLabel, "1.45M");
  assert.equal(safeData.cacheHitPercent, 65);
  assert.equal(safeData.peakHourLabel, "14:00");
  assert.equal(safeData.topModels[0]?.label, "claude-sonnet-4");
  assert.equal(safeData.topModels[1]?.label, "model");

  for (const theme of ["daily", "receipt"] as const) {
    const drawnTexts: string[] = [];
    const ctx: Canvas2DLikeContext = {
      fillStyle: "",
      strokeStyle: "",
      font: "",
      lineWidth: 1,
      fillRect: () => undefined,
      strokeRect: () => undefined,
      fillText: (text) => drawnTexts.push(text),
      beginPath: () => undefined,
      moveTo: () => undefined,
      lineTo: () => undefined,
      stroke: () => undefined,
    };
    renderCodingDailyCardToContext(ctx, safeData, theme);
    const joined = drawnTexts.join("\n");
    assert.ok(joined.includes("1.45M tokens"));
    assert.ok(joined.includes("claude-sonnet-4"));
    assert.ok(!joined.includes("corp.example"));
    assert.ok(!joined.includes("sk-secret"));
  }
});

test("X01 UsageHourlyHeatmap renders 7x24 heatmap and per-model TTFT P50/P90 table", () => {
  const snap = makeSnapshot();
  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <UsageHourlyHeatmap hourlyActivity={snap.hourlyActivity} models={snap.models} />
    </LCodeIntlProvider>,
  );
  assert.ok(html.includes("7×24 活跃时段热力图"));
  assert.ok(html.includes("分模型首字延迟"));
  assert.ok(html.includes("320 ms"));
  assert.ok(html.includes("780 ms"));
});
