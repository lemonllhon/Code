import type { AppUsageSnapshot } from "@lcode/shared";

export type CodingDailyShareTheme = "daily" | "receipt";

export interface SafeCodingDailyModelItem {
  readonly label: string;
  readonly sharePercent: number;
  readonly ttftP50Ms: number | null;
}

/**
 * 零原文分享卡严格白名单数据模型：
 * 仅允许聚合计数、脱敏后的模型短标识与 24 小时分布；绝不承载提示词、工作区路径、文件名、邮箱、账号或密钥。
 */
export interface SafeCodingDailyCardData {
  readonly rangeLabel: "7D" | "30D" | "ALL";
  readonly generatedDate: string;
  readonly totalTokensLabel: string;
  readonly totalSessions: number;
  readonly totalTurns: number;
  readonly activeDays: number;
  readonly currentStreakDays: number;
  readonly longestStreakDays: number;
  readonly cacheHitPercent: number;
  readonly avgTtftMs: number | null;
  readonly peakHourLabel: string | null;
  readonly hourlyCounts: readonly number[];
  readonly topModels: readonly SafeCodingDailyModelItem[];
}

const SENSITIVE_MODEL_PATTERN =
  /(?:@|https?:\/\/|[\\/]|sk-|pk-|AIza|ghp_|github_pat_|eyJ|token|secret|password|Users|home)/iu;

/** 白名单字符集清洗模型展示名，杜绝将路径、邮箱或凭据片段画进分享 PNG。 */
export function sanitizeShareModelLabel(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || SENSITIVE_MODEL_PATTERN.test(trimmed)) return "model";
  const cleaned = trimmed
    .replace(/[^A-Za-z0-9._: -]/gu, "")
    .slice(0, 34)
    .trim();
  return cleaned || "model";
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function buildSafeCodingDailyCardData(snapshot: AppUsageSnapshot): SafeCodingDailyCardData {
  const rangeLabel = snapshot.range === "7d" ? "7D" : snapshot.range === "30d" ? "30D" : "ALL";
  const generatedDate = new Date(snapshot.generatedAt || Date.now()).toISOString().slice(0, 10);
  const hourlyCounts = Array<number>(24).fill(0);
  if (snapshot.hourlyActivity) {
    for (const weekdayRow of snapshot.hourlyActivity.matrix) {
      for (let h = 0; h < 24; h += 1) {
        hourlyCounts[h] = (hourlyCounts[h] ?? 0) + (weekdayRow[h] ?? 0);
      }
    }
  }
  const peakHour = snapshot.hourlyActivity?.peakHour ?? null;
  const peakHourLabel = peakHour === null ? null : `${String(peakHour).padStart(2, "0")}:00`;
  const topModels: SafeCodingDailyModelItem[] = snapshot.models.slice(0, 3).map((model) => ({
    label: sanitizeShareModelLabel(model.modelId),
    sharePercent: Math.round(Math.max(0, Math.min(1, model.share)) * 100),
    ttftP50Ms: model.ttftP50Ms != null ? Math.round(model.ttftP50Ms) : null,
  }));

  return {
    rangeLabel,
    generatedDate,
    totalTokensLabel: formatCompactTokens(snapshot.summary.totalTokens),
    totalSessions: Math.max(0, Math.round(snapshot.summary.totalSessions)),
    totalTurns: Math.max(0, Math.round(snapshot.summary.totalTurns)),
    activeDays: Math.max(0, Math.round(snapshot.summary.activeDays)),
    currentStreakDays: Math.max(0, Math.round(snapshot.summary.currentStreakDays)),
    longestStreakDays: Math.max(0, Math.round(snapshot.summary.longestStreakDays)),
    cacheHitPercent: Math.round(Math.max(0, Math.min(1, snapshot.summary.cacheHitRate)) * 100),
    avgTtftMs:
      snapshot.summary.avgTimeToFirstTokenMs !== null
        ? Math.round(snapshot.summary.avgTimeToFirstTokenMs)
        : null,
    peakHourLabel,
    hourlyCounts,
    topModels,
  };
}

export interface Canvas2DLikeContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  lineWidth: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

export function renderCodingDailyCardToContext(
  ctx: Canvas2DLikeContext,
  data: SafeCodingDailyCardData,
  theme: CodingDailyShareTheme,
  width = 640,
  height = 820,
): void {
  const isReceipt = theme === "receipt";
  const bg = isReceipt ? "#f8f5ec" : "#0f1420";
  const card = isReceipt ? "#fffdf7" : "#171e2e";
  const ink = isReceipt ? "#1d232a" : "#f1f5f9";
  const muted = isReceipt ? "#64748b" : "#94a3b8";
  const accent = isReceipt ? "#0f766e" : "#38bdf8";
  const border = isReceipt ? "#d6d3c4" : "#28354d";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = card;
  ctx.fillRect(28, 28, width - 56, height - 56);
  ctx.strokeStyle = border;
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, width - 56, height - 56);

  ctx.fillStyle = accent;
  ctx.font = "bold 14px monospace";
  ctx.fillText(isReceipt ? "LCODE // CODING RECEIPT" : "LCODE // AI CODING DAILY", 56, 72);
  ctx.fillStyle = muted;
  ctx.font = "13px monospace";
  ctx.fillText(`${data.rangeLabel}  ·  ${data.generatedDate}`, 56, 96);

  ctx.fillStyle = ink;
  ctx.font = "bold 44px sans-serif";
  ctx.fillText(`${data.totalTokensLabel} tokens`, 56, 162);

  ctx.fillStyle = muted;
  ctx.font = "14px monospace";
  const statLines = [
    `SESSIONS: ${data.totalSessions}    TURNS: ${data.totalTurns}`,
    `ACTIVE DAYS: ${data.activeDays}    STREAK: ${data.currentStreakDays}d (MAX ${data.longestStreakDays}d)`,
    `CACHE HIT: ${data.cacheHitPercent}%    AVG TTFT: ${data.avgTtftMs !== null ? `${data.avgTtftMs} ms` : "--"}`,
    `PEAK HOUR: ${data.peakHourLabel ?? "--"}`,
  ];
  statLines.forEach((line, idx) => {
    ctx.fillText(line, 56, 210 + idx * 28);
  });

  // 顶部模型横向占比条
  ctx.strokeStyle = border;
  ctx.beginPath();
  ctx.moveTo(56, 336);
  ctx.lineTo(width - 56, 336);
  ctx.stroke();

  ctx.fillStyle = ink;
  ctx.font = "bold 15px monospace";
  ctx.fillText("TOP MODELS", 56, 368);

  const barWidth = width - 112;
  data.topModels.forEach((item, idx) => {
    const y = 400 + idx * 54;
    ctx.fillStyle = ink;
    ctx.font = "14px monospace";
    const latency = item.ttftP50Ms !== null ? ` · P50 ${item.ttftP50Ms}ms` : "";
    ctx.fillText(`${item.label} (${item.sharePercent}%${latency})`, 56, y);
    ctx.fillStyle = border;
    ctx.fillRect(56, y + 10, barWidth, 10);
    ctx.fillStyle = accent;
    ctx.fillRect(56, y + 10, Math.max(4, Math.round((barWidth * item.sharePercent) / 100)), 10);
  });

  // 24 小时活跃分布迷你柱状图
  ctx.fillStyle = ink;
  ctx.font = "bold 15px monospace";
  ctx.fillText("24H RHYTHM", 56, 592);
  const maxHour = Math.max(1, ...data.hourlyCounts);
  const chartBaseY = 708;
  const maxBarH = 88;
  const colW = Math.floor((width - 112) / 24);
  data.hourlyCounts.forEach((count, hour) => {
    const h = count > 0 ? Math.max(4, Math.round((count / maxHour) * maxBarH)) : 2;
    ctx.fillStyle = count > 0 ? accent : border;
    ctx.fillRect(56 + hour * colW, chartBaseY - h, Math.max(4, colW - 4), h);
  });

  ctx.fillStyle = muted;
  ctx.font = "12px monospace";
  ctx.fillText("Generated locally by LCode · Zero prompt / path / account data", 56, height - 54);
}
