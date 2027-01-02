import type { SharedQuotaFeedback } from "./shared-quota.js";

export type HttpCooldownFeedback = Pick<
  SharedQuotaFeedback,
  "statusCode" | "retryAfterMs" | "quotaResetAt" | "quotaExhausted"
> & { rateLimitScope?: string };

const limits = [30_000, 60_000, 120_000, 240_000, 300_000] as const;
const stages = /* @__PURE__ */ limits.map((_, index) => `unscoped-429:${index + 1}`);

/** 网关可能已更换上游账号。仅限制缺乏范围和额度证据的 429 对整条渠道的阻断时间。 */
export function isUnscopedRateLimit(feedback: HttpCooldownFeedback): boolean {
  return (
    feedback.statusCode === 429 &&
    feedback.rateLimitScope === undefined &&
    feedback.quotaResetAt === undefined &&
    !feedback.quotaExhausted
  );
}

export function providerCooldownDelay(feedback: HttpCooldownFeedback, failures = 0): number {
  const delay = feedback.retryAfterMs ?? 1000;
  if (!isUnscopedRateLimit(feedback)) return delay;
  return Math.min(delay, limits[Math.min(failures, limits.length - 1)] ?? limits[0]);
}

// 复用已有文件格式。阶段只描述连续限流，不能充当余额恢复证明。
export function cooldownStage(hint?: string): number {
  return hint ? stages.indexOf(hint) + 1 : 0;
}

export function cooldownStageHint(failures: number): string {
  return stages[Math.min(failures, stages.length - 1)]!;
}
