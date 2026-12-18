import { z } from "zod";
import type { AppUsageSnapshot } from "./usage-stats.js";

export const usageModelAliasesSchema = z
  .record(z.string().trim().min(1).max(300), z.string().trim().min(1).max(300))
  .superRefine((aliases, ctx) => {
    if (Object.keys(aliases).length > 200)
      ctx.addIssue({ code: "custom", message: "At most 200 model aliases are supported" });
    for (const from of Object.keys(aliases)) {
      const seen = new Set([from]);
      let next: string | undefined = aliases[from];
      while (next !== undefined) {
        if (seen.has(next)) {
          ctx.addIssue({
            code: "custom",
            path: [from],
            message: "Model aliases cannot refer to themselves or form a cycle",
          });
          break;
        }
        seen.add(next);
        next = Object.hasOwn(aliases, next) ? aliases[next] : undefined;
      }
    }
  });
export type UsageModelAliases = z.infer<typeof usageModelAliasesSchema>;

/** 统一模型 ID 比较键：去首尾空白并转小写，仅用于统计聚合，不改账本原值。 */
export function normalizeUsageModelIdKey(id: string): string {
  return id.trim().toLowerCase();
}

export function usageModelName(id: string, aliases: UsageModelAliases = {}): string {
  const trimmed = id.trim();
  if (!trimmed) return id;
  let current = trimmed;
  const aliasEntries = Object.entries(aliases);
  if (aliasEntries.length === 0) return current;
  const lowerMap = new Map<string, string>();
  for (const [from, to] of aliasEntries) {
    lowerMap.set(normalizeUsageModelIdKey(from), to);
  }
  const seen = new Set<string>();
  while (!seen.has(normalizeUsageModelIdKey(current))) {
    const key = normalizeUsageModelIdKey(current);
    const next = Object.hasOwn(aliases, current) ? aliases[current] : lowerMap.get(key);
    if (next === undefined) break;
    seen.add(key);
    current = next;
  }
  return current;
}

/** 别名与大小写归一化仅聚合已计费的查询结果，不能改账本、价格或路由。 */
export function projectAppUsageAliases(
  snapshot: AppUsageSnapshot,
  aliases: UsageModelAliases,
): AppUsageSnapshot {
  const hasAliases = Object.keys(aliases).length > 0;
  const seenKeys = new Set<string | null>();
  let hasCaseDuplicates = false;
  for (const row of snapshot.models) {
    const key = row.modelId === null ? null : normalizeUsageModelIdKey(row.modelId);
    if (seenKeys.has(key)) {
      hasCaseDuplicates = true;
      break;
    }
    seenKeys.add(key);
  }
  if (!hasAliases && !hasCaseDuplicates) return snapshot;
  const models = new Map<string | null, AppUsageSnapshot["models"][number]>();
  for (const row of snapshot.models) {
    const displayId = row.modelId === null ? null : usageModelName(row.modelId, aliases);
    const key = displayId === null ? null : normalizeUsageModelIdKey(displayId);
    const prior = models.get(key);
    if (!prior) models.set(key, { ...row, modelId: displayId });
    else {
      for (const field of [
        "totalTokens",
        "inputTokens",
        "outputTokens",
        "requestCount",
        "share",
      ] as const)
        prior[field] += row[field];
      if (prior.ttftP50Ms == null && row.ttftP50Ms != null) prior.ttftP50Ms = row.ttftP50Ms;
      if (prior.ttftP90Ms == null && row.ttftP90Ms != null) prior.ttftP90Ms = row.ttftP90Ms;
    }
  }
  const ordered = [...models.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  return {
    ...snapshot,
    models: ordered,
    summary: {
      ...snapshot.summary,
      favoriteModel: ordered[0]
        ? {
            modelId: ordered[0].modelId,
            totalTokens: ordered[0].totalTokens,
            share: ordered[0].share,
          }
        : null,
    },
    dailyModelUsage: snapshot.dailyModelUsage.map((day) => {
      const groups = new Map<string | null, { modelId: string | null; totalTokens: number }>();
      for (const row of day.models) {
        const displayId = row.modelId === null ? null : usageModelName(row.modelId, aliases);
        const key = displayId === null ? null : normalizeUsageModelIdKey(displayId);
        const existing = groups.get(key);
        if (existing) existing.totalTokens += row.totalTokens;
        else groups.set(key, { modelId: displayId, totalTokens: row.totalTokens });
      }
      return {
        ...day,
        models: [...groups.values()],
      };
    }),
  };
}
