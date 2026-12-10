import { z } from "zod";
import { routingStrategySchema } from "./provider-routing.js";

const finiteCount = z.number().finite().nonnegative();
const timestamp = z.string().datetime();

export const providerApiQuotaAdapterIdSchema = z.enum([
  "deepseek",
  "openrouter",
  "moonshot",
  "siliconflow",
]);
export type ProviderApiQuotaAdapterId = z.infer<typeof providerApiQuotaAdapterIdSchema>;

export const providerApiKeyQuotaErrorSchema = z.enum([
  "auth_failed",
  "rate_limited",
  "timeout",
  "request_failed",
  "invalid_response",
]);
export type ProviderApiKeyQuotaError = z.infer<typeof providerApiKeyQuotaErrorSchema>;

/** 单把 API Key 的只读余额/限额快照；绝不包含原始密钥、URL 凭据或厂商错误正文。 */
export const providerApiKeyQuotaSchema = z
  .object({
    keyId: z.string().min(1).max(200),
    keyLabel: z.string().max(160).optional(),
    status: z.enum(["ready", "unsupported", "unknown", "error"]),
    currency: z.string().max(16).optional(),
    balance: finiteCount.optional(),
    grantedBalance: finiteCount.optional(),
    toppedUpBalance: finiteCount.optional(),
    used: finiteCount.optional(),
    remaining: finiteCount.optional(),
    limit: finiteCount.optional(),
    unit: z.string().max(40).optional(),
    resetAt: timestamp.optional(),
    isFreeTier: z.boolean().optional(),
    available: z.boolean().optional(),
    display: z.string().max(160).optional(),
    stale: z.boolean(),
    checkedAt: timestamp.optional(),
    attemptedAt: timestamp.optional(),
    error: providerApiKeyQuotaErrorSchema.optional(),
  })
  .strict();
export type ProviderApiKeyQuota = z.infer<typeof providerApiKeyQuotaSchema>;

export const providerApiQuotaSnapshotSchema = z
  .object({
    providerId: z.string().min(1).max(200),
    adapterId: providerApiQuotaAdapterIdSchema.optional(),
    supported: z.boolean(),
    status: z.enum(["ready", "unsupported", "unknown", "error"]),
    totalEnabledKeys: z.number().int().nonnegative(),
    truncated: z.boolean(),
    items: z.array(providerApiKeyQuotaSchema).max(50),
    checkedAt: timestamp.optional(),
  })
  .strict();
export type ProviderApiQuotaSnapshot = z.infer<typeof providerApiQuotaSnapshotSchema>;

/** 面向设置诊断页的脱敏只读调度摘要，不含密钥、邮箱、路径或内部句柄。 */
export const providerRoutingStatusSummarySchema = z
  .object({
    requestedStrategy: routingStrategySchema,
    effectiveStrategy: routingStrategySchema,
    fallbackReason: z.string().max(80).optional(),
    activeReservations: z.number().int().nonnegative(),
    coolingCount: z.number().int().nonnegative(),
    blockedCount: z.number().int().nonnegative(),
    lastOutcome: z.enum(["success", "failed", "cancelled", "unknown"]).optional(),
    lastPhase: z.enum(["reserved", "dispatched", "cancelled", "ended"]).optional(),
    asOf: z.number().int().nonnegative(),
  })
  .strict();
export type ProviderRoutingStatusSummary = z.infer<typeof providerRoutingStatusSummarySchema>;
