import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { AppUsageHourlyActivityRow } from "@lcode/contracts";

/** 写入与查询允许的最大时钟前倾容差（60s）；超出视为未来异常时间戳并钳位，防止污染连击与 30 天保留。 */
export const MAX_USAGE_FUTURE_SKEW_MS = 60_000;

export function clampUsageTimestamp(ts: number, now = Date.now()): number {
  if (!Number.isFinite(ts) || ts < 0) return now;
  return ts > now + MAX_USAGE_FUTURE_SKEW_MS ? now : ts;
}

export function clampOptionalUsageTimestamp(
  ts: number | null | undefined,
  now = Date.now(),
): number | null {
  if (ts === undefined || ts === null) return null;
  return clampUsageTimestamp(ts, now);
}

/** 仅在查询起点未超过当前时刻时对上限施加未来时间戳保护，兼容固定历史/测试区间。 */
export function resolveSafeUsageUntil(since: number, until: number, now = Date.now()): number {
  if (since <= now + MAX_USAGE_FUTURE_SKEW_MS && until > now + MAX_USAGE_FUTURE_SKEW_MS) {
    return now;
  }
  return until;
}

/** Nearest-rank 分位数计算（输入数组无需预先排序；过滤非有限或负值）。 */
export function computeNearestRankPercentile(
  values: readonly number[],
  percentile: number,
): number | null {
  const valid = values
    .filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const rank = Math.min(valid.length, Math.max(1, Math.ceil((percentile / 100) * valid.length)));
  return Math.round(valid[rank - 1]!);
}

export interface ModelTtftPercentiles {
  ttftP50Ms: number | null;
  ttftP90Ms: number | null;
}

/** 查询各模型（大小写归一化 key）的首字延迟 P50 / P90。 */
export function queryAppModelTtftPercentiles(
  db: DatabaseSync,
  scopeSql: string,
  since: number,
  until: number,
): Map<string, ModelTtftPercentiles> {
  const rows = db
    .prepare(
      `${scopeSql}select lower(trim(coalesce(model_id, ''))) as modelKey,
         time_to_first_token_ms as ttftMs
       from model_usage
       where started_at >= ? and started_at <= ?
         and time_to_first_token_ms is not null
         and time_to_first_token_ms >= 0`,
    )
    .all(since, until) as Array<{ modelKey: string; ttftMs: number }>;

  const buckets = new Map<string, number[]>();
  for (const row of rows) {
    const list = buckets.get(row.modelKey);
    if (list) list.push(Number(row.ttftMs));
    else buckets.set(row.modelKey, [Number(row.ttftMs)]);
  }

  const out = new Map<string, ModelTtftPercentiles>();
  for (const [key, samples] of buckets) {
    out.set(key, {
      ttftP50Ms: computeNearestRankPercentile(samples, 50),
      ttftP90Ms: computeNearestRankPercentile(samples, 90),
    });
  }
  return out;
}

/** 计算本地时区 7×24（0=周日..6=周六 × 0..23 时）活跃时段请求数热力矩阵。 */
export function queryHourlyActivityMatrix(
  db: DatabaseSync,
  scopeSql: string,
  since: number,
  until: number,
  tzOffsetMs: number,
): AppUsageHourlyActivityRow {
  const matrix: number[][] = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  const rows = db
    .prepare(
      `${scopeSql}select started_at as startedAt
       from model_usage
       where started_at >= ? and started_at <= ?`,
    )
    .all(since, until) as Array<{ startedAt: number }>;

  for (const row of rows) {
    const localMs = Number(row.startedAt) + tzOffsetMs;
    if (!Number.isFinite(localMs)) continue;
    const d = new Date(localMs);
    const weekday = d.getUTCDay();
    const hour = d.getUTCHours();
    matrix[weekday]![hour]! += 1;
  }

  let maxCount = 0;
  let peakWeekday: number | null = null;
  let peakHour: number | null = null;
  for (let w = 0; w < 7; w += 1) {
    for (let h = 0; h < 24; h += 1) {
      const count = matrix[w]![h]!;
      if (count > maxCount) {
        maxCount = count;
        peakWeekday = w;
        peakHour = h;
      }
    }
  }
  return { matrix, maxCount, peakWeekday, peakHour };
}

/** 为 ProviderUsage 统计页的 models 组补充分模型 TTFT P50 / P90。 */
export function queryProviderModelTtftPercentiles(
  db: DatabaseSync,
  where: string,
  values: readonly SQLInputValue[],
  providerExpression: string,
  modelExpression: string,
): Map<string, ModelTtftPercentiles> {
  const rows = db
    .prepare(
      `select ${providerExpression} as providerId,
         lower(trim(coalesce(${modelExpression}, ''))) as modelKey,
         time_to_first_token_ms as ttftMs
       from model_usage
       where ${where}
         and time_to_first_token_ms is not null
         and time_to_first_token_ms >= 0`,
    )
    .all(...values) as Array<{ providerId: string; modelKey: string; ttftMs: number }>;

  const buckets = new Map<string, number[]>();
  for (const row of rows) {
    const key = `${row.providerId}\0${row.modelKey}`;
    const list = buckets.get(key);
    if (list) list.push(Number(row.ttftMs));
    else buckets.set(key, [Number(row.ttftMs)]);
  }
  const out = new Map<string, ModelTtftPercentiles>();
  for (const [key, samples] of buckets) {
    out.set(key, {
      ttftP50Ms: computeNearestRankPercentile(samples, 50),
      ttftP90Ms: computeNearestRankPercentile(samples, 90),
    });
  }
  return out;
}
