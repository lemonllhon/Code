import { z } from "zod";

const finiteCount = z.number().finite().nonnegative();
const timestamp = z.string().datetime();
const agyReadIssues = [
  "agy_verification_required",
  "agy_account_disabled",
  "agy_sign_in_required",
] as const;
export function readAntigravityAccountIssue(channel: string, value: unknown) {
  if (channel !== "antigravity-cli") return;
  return agyReadIssues.find((issue) => issue === value);
}
export const providerAccountQuotaWindowSchema = z
  .object({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(160),
    usedPercent: finiteCount.max(100).optional(),
    remainingPercent: finiteCount.max(100).optional(),
    used: finiteCount.optional(),
    remaining: finiteCount.optional(),
    limit: finiteCount.optional(),
    unit: z.string().max(40).optional(),
    resetAt: timestamp.optional(),
    expiresAt: timestamp.optional(),
    // 即将到期的只是余额子集，不能把整钱包或套餐重置时间当成到期事实。
    carryoverAmount: finiteCount.optional(),
    expiringAmount: finiteCount.optional(),
    expiringAt: timestamp.optional(),
    unlimited: z.boolean().optional(),
    display: z.string().max(160).optional(),
    modelId: z.string().max(160).optional(),
    pool: z.string().max(160).optional(),
    kind: z.enum(["rate", "budget", "expiring-balance", "informational", "unknown"]).optional(),
    // 一次读取可部分失败；已完整读到的限制窗口不能随 root partial 一起降为探测。
    quality: z.enum(["fresh", "partial", "stale"]).optional(),
    instanceId: z.string().min(1).max(256).optional(),
    stableId: z.boolean().optional(),
    quotaPoolId: z.string().min(1).max(256).optional(),
    scope: z.enum(["account", "organization", "model", "shared", "unknown"]).optional(),
    resetMode: z.enum(["fixed", "rolling", "none", "unknown"]).optional(),
    includedModelIds: z.array(z.string().min(1).max(256)).max(100).optional(),
    excludedModelIds: z.array(z.string().min(1).max(256)).max(100).optional(),
    provenance: z
      .object({
        source: z.literal("host-usage"),
        since: timestamp,
        until: timestamp,
        knownRequests: z.number().int().nonnegative(),
        totalRequests: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const providerAccountResetCardSchema = z
  .object({
    /** 厂商重置卡 ID（trim 后保留，超过 200 字符直接丢弃，严禁截断以防撞名另一张卡）。 */
    id: z.string().min(1).max(200).optional(),
    until: timestamp.optional(),
    window: z.enum(["fiveHour", "weekly"]).optional(),
  })
  .strict();
export const providerAccountQuotaSchema = z
  .object({
    connectionId: z.string().min(1),
    channelId: z.string().optional(),
    source: z.literal("upstream"),
    status: z.enum(["ready", "unknown", "unsupported", "error", "disabled", "removed"]),
    windows: z.array(providerAccountQuotaWindowSchema).max(100),
    stale: z.boolean(),
    /** 仅保存厂商对同一份套餐限额的明确裁决，百分比仍如实展示。 */
    rateLimitAllowed: z.boolean().optional(),
    partial: z.boolean().optional(),
    // checkedAt belongs to the last successful reading, not a failed refresh or cache hit.
    checkedAt: timestamp.optional(),
    attemptedAt: timestamp.optional(),
    plan: z.string().max(160).optional(),
    planExpiresAt: timestamp.optional(),
    renewal: z.enum(["auto", "off"]).optional(),
    balance: z.string().max(160).optional(),
    /** 同工作区多席位共享余额的不透明池标识（由 Host 哈希派生，绝不暴露原始 chatgpt_account_id）。 */
    creditsPool: z.string().min(1).max(64).optional(),
    /** Claude 30 天登录态 7 天内即将失效或已失效的动态投影时间（不落盘缓存）。 */
    signInExpiresAt: timestamp.optional(),
    /** 厂商可消费重置卡列表（按到期升序），供展示及后续显式核销引用。 */
    resetCards: z.array(providerAccountResetCardSchema).max(100).optional(),
    error: z
      .enum([
        "request_failed",
        "invalid_response",
        "account_changed",
        "service_closed",
        ...agyReadIssues,
      ])
      .optional(),
  })
  .strict();
export type ProviderAccountResetCard = z.infer<typeof providerAccountResetCardSchema>;
export type ProviderAccountQuotaWindow = z.infer<typeof providerAccountQuotaWindowSchema>;
export type ProviderAccountQuota = z.infer<typeof providerAccountQuotaSchema>;
