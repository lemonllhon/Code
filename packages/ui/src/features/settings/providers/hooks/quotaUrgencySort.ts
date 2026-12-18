import type {
  ProviderAccount,
  ProviderAccountQuotaWindow,
  ProviderApiKeyQuota,
} from "@lcode/shared";
import { readWindowRemainingPercent } from "./providerQuotaSummary.js";

function parseTimestampMs(value?: string): number {
  if (!value) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/**
 * 额度窗口紧迫度排序：剩余比例最低优先 -> 重置时间最近优先 -> 保持原序（稳定排序）。
 */
export function sortQuotaWindowsByUrgency(
  windows: readonly ProviderAccountQuotaWindow[],
): ProviderAccountQuotaWindow[] {
  return windows
    .map((window, index) => ({
      window,
      index,
      remaining: readWindowRemainingPercent(window) ?? Number.POSITIVE_INFINITY,
      resetMs: parseTimestampMs(window.resetAt),
    }))
    .sort((a, b) => a.remaining - b.remaining || a.resetMs - b.resetMs || a.index - b.index)
    .map((entry) => entry.window);
}

/**
 * OAuth 账号卡紧迫度排序：登录已过期优先 -> 7 天内即将过期优先（越近越前）-> 其余保持原序。
 */
export function sortQuotaAccountsByUrgency(
  accounts: readonly ProviderAccount[],
  now = Date.now(),
): ProviderAccount[] {
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  return accounts
    .map((account, index) => {
      const expired = account.authorizationStatus === "expired";
      const signInExpMs = parseTimestampMs(account.signInExpiresAt);
      const expiringSoon = Number.isFinite(signInExpMs) && signInExpMs - now <= SEVEN_DAYS_MS;
      const tier = expired ? 0 : expiringSoon ? 1 : account.enabled ? 2 : 3;
      return { account, index, tier, signInExpMs };
    })
    .sort((a, b) => a.tier - b.tier || a.signInExpMs - b.signInExpMs || a.index - b.index)
    .map((entry) => entry.account);
}

/**
 * API Key 额度卡紧迫度排序：错误/耗尽优先 -> 剩余比例最低优先 -> 余额最低优先 -> 保持原序。
 */
export function sortApiKeyQuotasByUrgency(
  items: readonly ProviderApiKeyQuota[],
): ProviderApiKeyQuota[] {
  return items
    .map((item, index) => {
      const isError = item.status === "error";
      const pct =
        item.limit !== undefined && item.limit > 0 && item.remaining !== undefined
          ? Math.max(0, Math.min(100, (item.remaining / item.limit) * 100))
          : null;
      const depleted =
        (pct !== null && pct <= 0) ||
        (item.remaining !== undefined && item.remaining <= 0) ||
        (item.balance !== undefined && item.balance <= 0);
      const tier = isError ? 0 : depleted ? 1 : 2;
      const pctRank = pct ?? Number.POSITIVE_INFINITY;
      const balanceRank = item.balance ?? Number.POSITIVE_INFINITY;
      return { item, index, tier, pctRank, balanceRank };
    })
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        a.pctRank - b.pctRank ||
        a.balanceRank - b.balanceRank ||
        a.index - b.index,
    )
    .map((entry) => entry.item);
}
