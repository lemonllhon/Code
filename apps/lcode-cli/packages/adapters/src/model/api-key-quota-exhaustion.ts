import {
  MAX_RATE_LIMIT_DELAY_MS,
  providerCooldownDelay,
  readRateLimitHint,
  readRateLimitScope,
  type SharedQuotaFeedback,
} from "@lcode/provider";
import type { ApiKeyObserveOptions } from "./api-key-lease.js";

/** 单把 API Key 明确余额/额度耗尽且未返回重置时间时的默认冷却时长（5 分钟）。 */
export const API_KEY_QUOTA_EXHAUSTION_COOLDOWN_MS = 5 * 60_000;
const MAX_QUOTA_ERROR_BODY_BYTES = 64 * 1024;

/**
 * 明确代表当前 Key/账户余额或配额耗尽的厂商业务码。
 *
 * 注意：故意不包含通用 429 速率限制码和 `AccountQuotaExceeded`（后者在无显式 scope 时
 * 走全供应商月度重置冷却，避免破坏跨 Key 月度限流保护）。
 */
const API_KEY_QUOTA_EXHAUSTION_CODES = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "exceeded_current_quota_error",
  "1113",
  "1308",
  "1310",
  "2056",
  "1008",
  "20097",
]);

function normalizeCode(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function isApiKeyQuotaExhaustionCode(value: unknown): boolean {
  const code = normalizeCode(value);
  return code !== undefined && API_KEY_QUOTA_EXHAUSTION_CODES.has(code);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 仅在明确 402 或带 JSON 业务码的错误响应上识别单 Key 余额/额度耗尽，不改写原始响应。 */
export async function detectApiKeyQuotaExhaustion(response: Response): Promise<boolean> {
  if (response.status === 402) return true;
  if (response.status !== 429 && response.status !== 403 && response.status !== 400) return false;
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType && !contentType.includes("json") && !contentType.includes("text/plain"))
    return false;
  const clone = response.clone();
  const reader = clone.body?.getReader();
  if (!reader) return false;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_QUOTA_ERROR_BODY_BYTES) return false;
      chunks.push(part.value);
    }
    const parsed = asRecord(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (!parsed) return false;
    const err = asRecord(parsed.error);
    const baseResp = asRecord(parsed.base_resp);
    for (const candidate of [
      err?.code,
      err?.type,
      err?.error_code,
      parsed.code,
      parsed.error_code,
      baseResp?.status_code,
    ]) {
      const code = normalizeCode(candidate);
      if (code && API_KEY_QUOTA_EXHAUSTION_CODES.has(code)) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function resolveApiKeyQuotaCooldown(
  headers: Pick<Headers, "get" | "has">,
  status: number,
  wallNow = Date.now(),
): { delayMs: number; resetAt?: number } {
  const hasExplicitHint =
    headers.has("x-lcode-quota-reset-at") ||
    headers.has("retry-after-ms") ||
    headers.has("retry-after");
  if (!hasExplicitHint) return { delayMs: API_KEY_QUOTA_EXHAUSTION_COOLDOWN_MS };
  const hint = readRateLimitHint(headers, wallNow);
  if (status !== 429 && hint.delayMs > MAX_RATE_LIMIT_DELAY_MS) {
    return { delayMs: MAX_RATE_LIMIT_DELAY_MS };
  }
  return {
    delayMs: hint.delayMs,
    ...(status === 429 && hint.resetAt !== undefined ? { resetAt: hint.resetAt } : {}),
  };
}

/** 普通 429 的推定范围与上游明确声明的 provider 不能混用，否则整个渠道可能被一条长等待锁住。 */
export function apiKeyHttpFeedback(
  status: number,
  headers: Headers,
  options: ApiKeyObserveOptions | undefined,
  explicitPool: boolean,
  now = Date.now(),
): SharedQuotaFeedback & { retryAfterMs: number } {
  const quotaExhausted = status === 402 || options?.quotaExhausted === true;
  const statusCode = quotaExhausted && status < 400 ? 402 : status;
  const explicitScope = readRateLimitScope(headers);
  const hint = quotaExhausted
    ? resolveApiKeyQuotaCooldown(headers, statusCode, now)
    : readRateLimitHint(headers, now);
  return {
    statusCode,
    ...(quotaExhausted ? { quotaExhausted: true } : {}),
    retryAfterMs: hint.delayMs,
    ...(hint.resetAt === undefined ? {} : { quotaResetAt: hint.resetAt }),
    rateLimitScope: quotaExhausted
      ? (explicitScope ?? (explicitPool ? "pool" : "key"))
      : explicitScope,
  };
}

export function resolveApiKeyObservePolicy(input: {
  status: number;
  headers: Headers;
  options?: ApiKeyObserveOptions;
  routed: boolean;
  quotaPoolId?: string;
  resources: { key: string; model: string; shared?: string };
  now: number;
}):
  | "revoke"
  | "request"
  | undefined
  | {
      scope: string;
      feedback: SharedQuotaFeedback;
      delayMs: number;
      resetAt?: number;
      affected?: string;
      rejected: boolean;
      rejectedPoolId?: string;
    } {
  const quotaExhausted = input.status === 402 || input.options?.quotaExhausted === true;
  const auth = input.status === 401 || input.status === 403;
  if (
    !auth &&
    !quotaExhausted &&
    input.status !== 429 &&
    !(input.routed && input.status >= 500 && input.status <= 599)
  )
    return;
  const feedback = apiKeyHttpFeedback(
    input.status,
    input.headers,
    input.options,
    Boolean(input.quotaPoolId),
    input.now,
  );
  const scope = feedback.rateLimitScope ?? (input.status === 429 ? "provider" : "model");
  // 只有凭据本身失效才摘除整把 Key；请求级拒绝不改变健康度，其他作用域只隔离相关资源。
  if (scope === "request") return "request";
  if (auth && !quotaExhausted && (!feedback.rateLimitScope || scope === "key")) return "revoke";
  const affected =
    scope === "key"
      ? input.resources.key
      : scope === "model"
        ? input.resources.model
        : scope === "shared" || scope === "pool"
          ? input.resources.shared
          : "provider";
  const poolScoped = (scope === "pool" || scope === "shared") && Boolean(input.quotaPoolId);
  return {
    scope,
    feedback,
    delayMs: input.routed ? feedback.retryAfterMs : providerCooldownDelay(feedback),
    resetAt: feedback.quotaResetAt,
    affected,
    rejected:
      (quotaExhausted || input.status === 429 || auth) &&
      (scope === "key" || scope === "model" || poolScoped),
    ...(poolScoped ? { rejectedPoolId: input.quotaPoolId } : {}),
  };
}

/** 无路由许可的兼容入口也须同时冷却同池成员；单 Key 拒绝不扫描整个目录。 */
export function* affectedKeyIndexes(
  keys: readonly { routing?: { quotaPoolId?: string } }[],
  index: number,
  poolId?: string,
) {
  if (!poolId) yield index;
  else for (const [i, key] of keys.entries()) if (key.routing?.quotaPoolId === poolId) yield i;
}

/** 判定单把 Key 失败后是否存在另一把不同（且不在同已冷却共享池）的可用候选 Key。 */
export function hasAlternateApiKey(input: {
  keys: readonly { id: string; routing?: { quotaPoolId?: string } }[];
  failedKeyId: string;
  failedPoolId?: string;
  isUnavailable: (id: string) => boolean;
}): boolean {
  for (const candidate of input.keys) {
    if (candidate.id === input.failedKeyId) continue;
    if (input.failedPoolId && candidate.routing?.quotaPoolId === input.failedPoolId) continue;
    if (!input.isUnavailable(candidate.id)) return true;
  }
  return false;
}
