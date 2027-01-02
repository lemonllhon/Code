import { readQuotaRecoveryExtra, readRateLimitHint, type RoutingRecovery } from "@lcode/provider";
import type { ProviderAccountQuotaWindow } from "@lcode/shared";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";

type Cached = ReturnType<ProviderAccountQuotas["peek"]>;
const MAX_REST = 35 * 86400000;
const DEFAULT_REST = 5 * 3600000;
const MARKER = "x-lcode-credit-exhausted";
const relevant = (w: ProviderAccountQuotaWindow) =>
  ["primary_window", "secondary_window", "spend-cap", "credits"].includes(w.id);
const exhausted = (w: ProviderAccountQuotaWindow) =>
  !w.unlimited && (w.remaining === 0 || (w.usedPercent ?? 0) >= 100);
const available = (w: ProviderAccountQuotaWindow) =>
  w.unlimited ||
  (w.remaining !== undefined
    ? w.remaining > 0
    : w.usedPercent !== undefined && w.usedPercent < 100);
export const completeAccountQuota = (cached: Cached): cached is NonNullable<Cached> =>
  !!cached &&
  cached.value.status === "ready" &&
  cached.value.source === "upstream" &&
  !cached.value.stale &&
  !cached.value.partial &&
  cached.value.windows.every((w) => !w.quality || w.quality === "fresh");

/** 只使用被拒账号在 1113 之后发起的完整 Coding Plan 读数，避免已在途的旧额度解除冷却。 */
export function recoverZcodePlan(
  owner: RoutingRecovery,
  key: string,
  cached: Cached,
  now: number,
): void {
  const hint = owner.recoveryHint(key);
  if (
    !hint?.startsWith("zcode-plan:") ||
    !completeAccountQuota(cached) ||
    !cached?.readStartedAt ||
    cached.readStartedAt <= Number(hint.slice("zcode-plan:".length))
  )
    return;
  const limits = cached.value.windows.filter((w) => w.id.startsWith("zcode-coding-limit-"));
  if (
    limits.length &&
    limits.every((w) => available(w) && (!w.resetAt || Date.parse(w.resetAt) > now))
  )
    owner.recover(key, hint);
}

/** 保存拒绝时的权威读数版本；新版本本身不证明恢复，必须存在真实的窗口/余额变化。 */
export function codexCreditHint(cached: Cached, at: number): string | undefined {
  if (!completeAccountQuota(cached)) return undefined;
  const windows = cached!.value.windows.filter(relevant);
  const hint = JSON.stringify({
    at,
    revision: cached!.revision,
    full: windows.filter(exhausted).map((w) => ({ id: w.id, resetAt: w.resetAt })),
    credits: windows.find((w) => w.id === "credits")?.remaining,
  });
  return hint.length <= 8192 ? hint : undefined;
}

export function recoverCodexCredit(
  owner: RoutingRecovery,
  key: string,
  cached: Cached,
  now: number,
): void {
  const hint = owner.recoveryHint(key);
  if (!hint || !completeAccountQuota(cached)) return;
  // 同一个 Codex 账号也会遇到普通 429，只有 402 私有证明可按信用窗口解析。
  const credit = readQuotaRecoveryExtra(hint) ?? hint;
  if (!credit.startsWith("{")) return;
  const baseline: {
    at?: number;
    revision: number;
    full: { id: string; resetAt?: string }[];
    credits?: number;
  } = JSON.parse(credit);
  if (
    baseline.at !== undefined &&
    cached.readStartedAt !== undefined &&
    cached.readStartedAt <= baseline.at
  )
    return;
  if (cached!.revision <= baseline.revision) return;
  const windows = cached!.value.windows.filter(relevant);
  const renewed =
    baseline.full.length > 0 &&
    baseline.full.every((prior) => {
      const current = windows.find((w) => w.id === prior.id);
      // 新修订可能携带旧周期的迟到数值；过期或倒退的窗口不能作为恢复证明。
      return (
        current &&
        available(current) &&
        (!prior.resetAt ||
          (current.resetAt && Date.parse(current.resetAt) >= Date.parse(prior.resetAt))) &&
        (!current.resetAt || Date.parse(current.resetAt) > now)
      );
    });
  const balance = windows.find((w) => w.id === "credits")?.remaining;
  if (
    renewed ||
    (baseline.credits !== undefined &&
      balance !== undefined &&
      balance > baseline.credits &&
      balance > 0)
  )
    owner.recover(key, hint);
}

function timestamp(value: unknown, now: number): number | undefined {
  let result: number;
  if (typeof value === "number" && Number.isFinite(value))
    result = value < 1e12 ? value * 1000 : value;
  else if (typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/u.test(value))
    result = Date.parse(value);
  else return undefined;
  return Number.isFinite(result) && result > now ? Math.min(now + MAX_REST, result) : undefined;
}

async function resetFromBody(response: Response, now: number): Promise<number | undefined> {
  const reader = response.clone().body?.getReader();
  if (!reader) return undefined;
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 65536) return undefined;
      chunks.push(part.value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    for (const item of [value?.error, value])
      for (const field of ["resets_at", "reset_at"])
        if (timestamp(item?.[field], now)) return timestamp(item[field], now);
  } catch {
    /* 非 JSON/截断错误体不提供额度事实，保留原始响应。 */
  } finally {
    void reader.cancel().catch(() => {});
  }
  return undefined;
}

/** 只在 Host 已选中的 Codex 账号上标注 402；不改状态/错误体，也不重放模型 POST。 */
export async function codexCreditResponse(
  response: Response,
  channel: string,
  cached: Cached,
  now: number,
): Promise<Response> {
  if (channel !== "codex" || response.status !== 402) {
    if (!response.headers.has(MARKER)) return response;
    const headers = new Headers(response.headers);
    headers.delete(MARKER);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const headers = new Headers(response.headers);
  const bodyReset = await resetFromBody(response, now);
  const headerReset =
    timestamp(Number(headers.get("x-codex-reset-at")), now) ??
    timestamp(Number(headers.get("x-lcode-quota-reset-at")), now);
  const fullResets = completeAccountQuota(cached)
    ? cached!.value.windows
        .filter((w) => relevant(w) && exhausted(w))
        .map((w) => timestamp(w.resetAt, now))
        .filter((v): v is number => v !== undefined)
    : [];
  const explicitRetry = ["retry-after", "retry-after-ms"].some((name) => headers.has(name))
    ? readRateLimitHint(headers, now).delayMs
    : undefined;
  const reset =
    bodyReset ??
    headerReset ??
    (fullResets.length ? Math.max(...fullResets) : undefined) ??
    now + (explicitRetry ?? DEFAULT_REST);
  headers.set(MARKER, "codex");
  headers.set("x-lcode-rate-limit-scope", "key");
  headers.set("x-lcode-quota-reset-at", String(Math.ceil(Math.min(now + MAX_REST, reset))));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function recoverAccountCredit(
  channel: string,
  owner: RoutingRecovery,
  key: string,
  cached: Cached,
  now: number,
): void {
  if (channel === "codex") recoverCodexCredit(owner, key, cached, now);
  if (channel === "zai" || channel === "bigmodel") recoverZcodePlan(owner, key, cached, now);
}

export function observeZcodePlanRefusal(
  channel: string,
  response: Response,
  owner: RoutingRecovery,
  permit: Parameters<RoutingRecovery["fail"]>[0],
  account: string,
  now: number,
): boolean {
  if (
    (channel === "zai" || channel === "bigmodel") &&
    response.status === 429 &&
    response.headers.get("x-lcode-zcode-plan-refusal") === "1113"
  ) {
    owner.fail(
      permit,
      [account],
      now + readRateLimitHint(response.headers, now).delayMs,
      `zcode-plan:${now}`,
    );
    return true;
  }
  return false;
}
