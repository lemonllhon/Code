import type { OAuthAccountQuotaEntry } from "./providerQuotaSummary.js";

const DAY_MS = 24 * 60 * 60 * 1000;

function readNumericCredits(entry: OAuthAccountQuotaEntry): number | null {
  const window = entry.quota.windows.find(
    (item) =>
      item.id === "credits" && item.remaining !== undefined && Number.isFinite(item.remaining),
  );
  if (window?.remaining !== undefined) return window.remaining;
  const raw = entry.quota.balance?.trim();
  if (!raw) return null;
  const match = /^([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)\s*credits?\b/iu.exec(raw);
  if (!match) return null;
  const parsed = Number(match[1]!.replaceAll(",", ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * 汇总多账号 OAuth 余额积分并按 `creditsPool` 对同工作区多席位去重（magpie f11531ca0）：
 * 同一 `creditsPool` 只保留 `checkedAt` 最新的读数，避免团队多席位把工作区余额翻倍计算。
 */
export function sumDeduplicatedOAuthCredits(
  entries: readonly OAuthAccountQuotaEntry[],
): { readonly total: number; readonly sharedPools: number } | null {
  let soloTotal = 0;
  let count = 0;
  const pooled = new Map<string, { value: number; checkedAt: number; seats: number }>();

  for (const entry of entries) {
    if (entry.account.enabled === false) continue;
    if (entry.quota.status !== "ready" && !entry.quota.stale) continue;
    const credits = readNumericCredits(entry);
    if (credits === null) continue;
    count++;
    const pool = entry.quota.creditsPool?.trim();
    if (!pool) {
      soloTotal += credits;
      continue;
    }
    const checkedAt = entry.quota.checkedAt ? Date.parse(entry.quota.checkedAt) : 0;
    const prev = pooled.get(pool);
    if (!prev) {
      pooled.set(pool, {
        value: credits,
        checkedAt: Number.isFinite(checkedAt) ? checkedAt : 0,
        seats: 1,
      });
    } else {
      prev.seats++;
      if ((Number.isFinite(checkedAt) ? checkedAt : 0) >= prev.checkedAt) {
        prev.value = credits;
        prev.checkedAt = Number.isFinite(checkedAt) ? checkedAt : 0;
      }
    }
  }

  if (count === 0) return null;
  let total = soloTotal;
  let sharedPools = 0;
  for (const bucket of pooled.values()) {
    total += bucket.value;
    if (bucket.seats > 1) sharedPools++;
  }
  return { total, sharedPools };
}

/** 计算登录截止时间距今剩余天数；已到期返回 0，不可解析或缺失返回 null。 */
export function computeSignInDaysRemaining(
  signInExpiresAt: string | undefined,
  now = Date.now(),
): number | null {
  if (!signInExpiresAt) return null;
  const target = Date.parse(signInExpiresAt);
  if (!Number.isFinite(target)) return null;
  const diff = target - now;
  return diff <= 0 ? 0 : Math.ceil(diff / DAY_MS);
}
