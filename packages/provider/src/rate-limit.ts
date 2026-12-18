import type { RoutingWindow } from "@lcode/shared/provider-routing";
import { MAX_MONTHLY_QUOTA_DELAY_MS } from "./quota-reset.js";

export interface RateLimitHint {
  readonly scope: "key" | "model" | "pool" | "provider" | "request" | "shared";
  readonly delayMs: number;
  readonly resetAt?: number;
}
export const MAX_RATE_LIMIT_DELAY_MS = 86_400_000;
export const CONCURRENCY_LIMIT_COOLDOWN_MS = 5_000;

const URL_IN_ERROR_RE = /https?:\/\/\S+/giu;
// 原因：Kimi Code 等上游在并发槽打满时返回 HTTP 403 access_terminated_error，属于瞬态并发上限而非永久封禁或套餐耗尽。
// 修复依据：在剥离 URL 后精确匹配并发限制短语，同时严格排除余额/账单/周期额度/账号封禁语义，防止误放行真实鉴权或计费拒绝。
const CONCURRENT_LIMIT_RE =
  /concurrent.?(?:requests?|calls?|connections?).?limit|concurrency.?limit|too many concurrent|并发(?:请求|数)?(?:过多|过高|超限|达到上限|限制)/iu;
const CONCURRENT_NON_TRANSIENT_RE =
  /insufficient.?balance|credit|billing|\bbalance\b|usage.?limit|limit.{0,24}resets|per.?(?:hour|day|week|month)|\bhours?\b|hourly|daily|weekly|monthly|\b[rt]p[dh]\b|\bquota\b|\ballowance\b|account.?suspended|invalid.?api.?key|额度|用量|套餐|限额已用完|余额不足|小时|每天|每日|每周|每月/iu;

function extractErrorBodyText(body: unknown): string {
  if (typeof body === "string") return body.slice(0, 16_384);
  if (!body || typeof body !== "object") return "";
  const record = body as Record<string, unknown>;
  const nested =
    record.error && typeof record.error === "object"
      ? (record.error as Record<string, unknown>)
      : undefined;
  const parts: string[] = [];
  for (const candidate of [
    nested?.message,
    nested?.msg,
    record.message,
    record.msg,
    typeof record.error === "string" ? record.error : undefined,
  ]) {
    if (typeof candidate === "string" && candidate.trim()) parts.push(candidate.trim());
  }
  return parts.join(" ").slice(0, 16_384);
}

/** 判定 403/429 响应是否为瞬态在途并发上限（非余额、长周期配额或凭据失效）。 */
export function isConcurrencyLimitResponse(status: number | undefined, body: unknown): boolean {
  if (status !== 403 && status !== 429) return false;
  const raw = extractErrorBodyText(body);
  if (!raw) return false;
  const cleaned = raw.replace(URL_IN_ERROR_RE, " ");
  return CONCURRENT_LIMIT_RE.test(cleaned) && !CONCURRENT_NON_TRANSIENT_RE.test(cleaned);
}

export function readRateLimitScope(
  headers: Pick<Headers, "get">,
): RateLimitHint["scope"] | undefined {
  const raw = headers.get("x-lcode-rate-limit-scope")?.trim().toLowerCase();
  return raw === "key" ||
    raw === "model" ||
    raw === "pool" ||
    raw === "provider" ||
    raw === "request" ||
    raw === "shared"
    ? raw
    : undefined;
}

/** 仅信任显式网关作用域契约；剩余额度头或错误文本不能证明每把 Key 有独立额度。 */
export function readRateLimitHint(
  headers: Pick<Headers, "get">,
  wallNow = Date.now(),
): RateLimitHint {
  const scope = readRateLimitScope(headers) ?? "provider";
  const resetAt = Number(headers.get("x-lcode-quota-reset-at"));
  if (
    Number.isFinite(resetAt) &&
    resetAt > wallNow &&
    resetAt - wallNow <= MAX_MONTHLY_QUOTA_DELAY_MS
  )
    return { scope, delayMs: resetAt - wallNow, resetAt };
  const milliseconds = nonNegative(headers.get("retry-after-ms"));
  const retryAfter = headers.get("retry-after")?.trim();
  const seconds = nonNegative(retryAfter ?? null);
  const date = retryAfter && /^[A-Za-z]{3}, /u.test(retryAfter) ? Date.parse(retryAfter) : NaN;
  const value =
    milliseconds ??
    (seconds !== undefined
      ? seconds * 1000
      : Number.isFinite(date)
        ? Math.max(0, date - wallNow)
        : 1000);
  return { scope, delayMs: Math.min(MAX_RATE_LIMIT_DELAY_MS, value) };
}

const CARRIED_WAIT_HEADER_KEYS = [
  "retry-after-ms",
  "retry-after",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "anthropic-ratelimit-requests-reset",
] as const;

/**
 * 提取 ChatGPT/Codex JSON 或 SSE 错误载荷中内嵌的 headers.retry-after(-ms) 与重置等待时长；
 * 返回值始终钳制在 [0, MAX_RATE_LIMIT_DELAY_MS]，防止异常极大值冻结重试。
 */
export function extractCarriedRetryAfterMs(
  body: unknown,
  wallNow = Date.now(),
): number | undefined {
  let parsed = body;
  if (typeof parsed === "string") {
    const trimmed = parsed.trim();
    if (!trimmed.startsWith("{") || !trimmed.includes('"headers"')) return undefined;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const root = parsed as Record<string, unknown>;
  const errObj =
    root.error && typeof root.error === "object"
      ? (root.error as Record<string, unknown>)
      : undefined;
  const respObj =
    root.response && typeof root.response === "object"
      ? (root.response as Record<string, unknown>)
      : undefined;
  const respErrObj =
    respObj?.error && typeof respObj.error === "object"
      ? (respObj.error as Record<string, unknown>)
      : undefined;
  const bags = [errObj?.headers, respErrObj?.headers, root.headers];
  const collected = new Map<string, string>();
  for (const bag of bags) {
    if (!bag || typeof bag !== "object" || Array.isArray(bag)) continue;
    for (const [k, v] of Object.entries(bag as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (
        !(CARRIED_WAIT_HEADER_KEYS as readonly string[]).includes(lower) ||
        collected.has(lower)
      ) {
        continue;
      }
      if (typeof v === "string" && v.trim()) collected.set(lower, v.trim());
      else if (typeof v === "number" && Number.isFinite(v) && v >= 0)
        collected.set(lower, String(v));
    }
  }
  if (collected.size === 0) return undefined;
  const ms = nonNegative(collected.get("retry-after-ms") ?? null);
  if (ms !== undefined) return Math.min(MAX_RATE_LIMIT_DELAY_MS, Math.round(ms));
  const retryAfter = collected.get("retry-after");
  if (retryAfter !== undefined) {
    const sec = nonNegative(retryAfter);
    if (sec !== undefined) return Math.min(MAX_RATE_LIMIT_DELAY_MS, Math.round(sec * 1000));
    const date = /^[A-Za-z]{3}, /u.test(retryAfter) ? Date.parse(retryAfter) : NaN;
    if (Number.isFinite(date))
      return Math.min(MAX_RATE_LIMIT_DELAY_MS, Math.max(0, date - wallNow));
  }
  for (const key of [
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "anthropic-ratelimit-requests-reset",
  ]) {
    const resetAt = parseRateLimitResetAt(collected.get(key), wallNow);
    if (resetAt !== undefined) {
      return Math.min(MAX_RATE_LIMIT_DELAY_MS, Math.max(0, resetAt - wallNow));
    }
  }
  return undefined;
}

const DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * 解析上游限流重置头：支持 OpenAI Go 相对时长（如 500ms / 1s / 6m0s / 1h2m3s）、
 * 相对秒数、Unix 秒/毫秒时间戳、ISO-8601 与 RFC 7231 HTTP 日期。
 */
export function parseRateLimitResetAt(
  raw: string | null | undefined,
  wallNow = Date.now(),
): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (/^(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))+$/iu.test(trimmed)) {
    let totalMs = 0;
    for (const match of trimmed.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/giu)) {
      const value = Number(match[1]);
      const factor = DURATION_UNIT_MS[match[2]!.toLowerCase()];
      if (!Number.isFinite(value) || !factor) return undefined;
      totalMs += value * factor;
    }
    if (!Number.isFinite(totalMs) || totalMs < 0 || totalMs > MAX_MONTHLY_QUOTA_DELAY_MS)
      return undefined;
    return wallNow + Math.ceil(totalMs);
  }
  const numeric = nonNegative(trimmed);
  if (numeric !== undefined) {
    if (numeric <= MAX_MONTHLY_QUOTA_DELAY_MS / 1000) return wallNow + Math.ceil(numeric * 1000);
    if (numeric >= 1e9 && numeric < 1e11) return Math.round(numeric * 1000);
    if (numeric >= 1e11 && numeric <= 253_402_300_799_999) return Math.round(numeric);
    return undefined;
  }
  if (/^\d{4}-\d{2}-\d{2}/u.test(trimmed) || /^[A-Za-z]{3}, /u.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0 && parsed <= 253_402_300_799_999) return parsed;
  }
  return undefined;
}

const RATE_LIMIT_WINDOW_SPECS = [
  {
    resourceId: "requests",
    unit: "requests",
    remainingHeader: "x-ratelimit-remaining-requests",
    limitHeader: "x-ratelimit-limit-requests",
    resetHeader: "x-ratelimit-reset-requests",
  },
  {
    resourceId: "tokens",
    unit: "tokens",
    remainingHeader: "x-ratelimit-remaining-tokens",
    limitHeader: "x-ratelimit-limit-tokens",
    resetHeader: "x-ratelimit-reset-tokens",
  },
  {
    resourceId: "anthropic-requests",
    unit: "requests",
    remainingHeader: "anthropic-ratelimit-requests-remaining",
    limitHeader: "anthropic-ratelimit-requests-limit",
    resetHeader: "anthropic-ratelimit-requests-reset",
  },
  {
    resourceId: "anthropic-tokens",
    unit: "tokens",
    remainingHeader: "anthropic-ratelimit-tokens-remaining",
    limitHeader: "anthropic-ratelimit-tokens-limit",
    resetHeader: "anthropic-ratelimit-tokens-reset",
  },
  {
    resourceId: "anthropic-input-tokens",
    unit: "input_tokens",
    remainingHeader: "anthropic-ratelimit-input-tokens-remaining",
    limitHeader: "anthropic-ratelimit-input-tokens-limit",
    resetHeader: "anthropic-ratelimit-input-tokens-reset",
  },
  {
    resourceId: "anthropic-output-tokens",
    unit: "output_tokens",
    remainingHeader: "anthropic-ratelimit-output-tokens-remaining",
    limitHeader: "anthropic-ratelimit-output-tokens-limit",
    resetHeader: "anthropic-ratelimit-output-tokens-reset",
  },
] as const;

/** 从 OpenAI 与 Anthropic 响应头提取只读限流窗口，供 API Key 调度与诊断复用。 */
export function readRateLimitQuotaWindows(
  headers: Pick<Headers, "get">,
  wallNow: number,
  nextRevision: () => number,
): RoutingWindow[] {
  const windows: RoutingWindow[] = [];
  for (const spec of RATE_LIMIT_WINDOW_SPECS) {
    const rawRemaining = headers.get(spec.remainingHeader);
    const rawLimit = headers.get(spec.limitHeader);
    if (rawRemaining === null || rawLimit === null) continue;
    const remaining = Number(rawRemaining);
    const limit = Number(rawLimit);
    if (!Number.isFinite(remaining) || remaining < 0 || !Number.isFinite(limit) || limit <= 0)
      continue;
    const resetAt = parseRateLimitResetAt(headers.get(spec.resetHeader), wallNow);
    windows.push({
      resourceId: spec.resourceId,
      instanceId: resetAt !== undefined ? String(resetAt) : "unverified-period",
      revision: nextRevision(),
      kind: "rate",
      quality: "fresh",
      remaining,
      limit,
      unit: spec.unit,
      ...(resetAt !== undefined ? { resetAt } : {}),
    });
  }
  return windows;
}

function nonNegative(value: string | null): number | undefined {
  if (!value || !/^\d+(?:\.\d+)?$/u.test(value.trim())) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 实例由执行 owner 持有；不同代次可以引用同一共同窗口，不建立全局限流状态。 */
export class RateLimitWindow {
  private deadline = 0;
  private readonly closing = new AbortController();
  constructor(readonly now: () => number = () => performance.now()) {}
  get signal(): AbortSignal {
    return this.closing.signal;
  }
  remainingMs(): number {
    return Math.max(0, this.deadline - this.now());
  }
  extend(delayMs: number, resetAt?: number): void {
    const limit =
      resetAt !== undefined &&
      resetAt > Date.now() &&
      resetAt - Date.now() <= MAX_MONTHLY_QUOTA_DELAY_MS
        ? MAX_MONTHLY_QUOTA_DELAY_MS
        : MAX_RATE_LIMIT_DELAY_MS;
    this.deadline = Math.max(this.deadline, this.now() + Math.min(limit, Math.max(0, delayMs)));
  }
  async wait(signal?: AbortSignal): Promise<void> {
    const combined = signal ? AbortSignal.any([signal, this.signal]) : this.signal;
    for (;;) {
      combined.throwIfAborted();
      const remaining = this.remainingMs();
      if (remaining === 0) return;
      await waitForRateLimitDelay(remaining, combined);
    }
  }
  dispose(): void {
    this.closing.abort(new DOMException("Rate limit owner disposed", "AbortError"));
  }
}

export async function waitForRateLimitDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(signal.reason);
    };
    const timer = setTimeout(
      () => {
        cleanup();
        resolve();
        // 月度窗口可能超过 Node 单次 timer 上限；由 owner 循环重新检查剩余时间。
      },
      Math.min(2_147_483_647, Math.ceil(delayMs)),
    );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
