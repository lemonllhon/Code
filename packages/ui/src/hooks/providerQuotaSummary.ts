import type {
  ProviderAccount,
  ProviderAccountQuota,
  ProviderAccountQuotaWindow,
  ProviderApiQuotaSnapshot,
} from "@lcode/shared";

export type QuotaSeverity = "normal" | "warning" | "danger";

export interface CompactQuotaBadge {
  /** 极简周期前缀，如 "5h"、"7d"、"月"；无明确周期时省略。 */
  readonly prefix?: string;
  /** 核心数值读数，如 "97%"、"¥42.5"、"$37.25"、"1.2K"。 */
  readonly primary: string;
  /** 多账号 / 多 Key 数量后缀，如 "· 2"。 */
  readonly countBadge?: string;
  /** 单行拼接展示文案（适用于菜单微标与 aria/title）。 */
  readonly text: string;
  readonly severity: QuotaSeverity;
  /** 可用于跨账号比较余量宽裕度的规范化数值（越高越宽裕）。 */
  readonly headroomScore: number;
  readonly resetAt?: string;
  readonly expiresAt?: string;
  readonly stale?: boolean;
}

export interface OAuthAccountQuotaEntry {
  readonly account: ProviderAccount;
  readonly quota: ProviderAccountQuota;
}

export interface OAuthChannelQuotaSummary {
  readonly badge: CompactQuotaBadge;
  readonly selectedConnectionId: string;
  readonly totalAccounts: number;
}

const LOW_PERCENT_THRESHOLD = 15;

function isChineseLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

export function readWindowRemainingPercent(window: ProviderAccountQuotaWindow): number | null {
  if (window.unlimited) return null;
  if (window.remainingPercent !== undefined && Number.isFinite(window.remainingPercent))
    return Math.max(0, Math.min(100, window.remainingPercent));
  if (window.usedPercent !== undefined && Number.isFinite(window.usedPercent))
    return Math.max(0, Math.min(100, 100 - window.usedPercent));
  if (window.limit !== undefined && Number.isFinite(window.limit) && window.limit > 0) {
    if (window.remaining !== undefined && Number.isFinite(window.remaining))
      return Math.max(0, Math.min(100, (window.remaining / window.limit) * 100));
    if (window.used !== undefined && Number.isFinite(window.used))
      return Math.max(0, Math.min(100, ((window.limit - window.used) / window.limit) * 100));
  }
  return null;
}

function formatPercentValue(percent: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  return clamped > 0 && clamped < 1
    ? `${Math.max(0.1, Number(clamped.toFixed(1)))}%`
    : `${Math.round(clamped)}%`;
}

function severityFromPercent(percent: number): QuotaSeverity {
  return percent <= 0 ? "danger" : percent <= LOW_PERCENT_THRESHOLD ? "warning" : "normal";
}

function parseWindowPeriod(
  window: Pick<ProviderAccountQuotaWindow, "id" | "name">,
  locale: string,
): { prefix: string; hours: number } | null {
  for (const raw of [window.name, window.id]) {
    const text = raw.trim();
    const h = /(\d+)\s*(?:-|\s)*(?:h|hr|hrs|hour|hours|小时)(?:\b|(?![a-z]))/iu.exec(text);
    if (h && Number(h[1]) > 0) return { prefix: `${Number(h[1])}h`, hours: Number(h[1]) };
    const d = /(\d+)\s*(?:-|\s)*(?:d|day|days|天)(?:\b|(?![a-z]))/iu.exec(text);
    if (d && Number(d[1]) > 0) return { prefix: `${Number(d[1])}d`, hours: Number(d[1]) * 24 };
    const m = /(\d+)\s*(?:-|\s)*(?:m|min|mins|minute|minutes|分钟)(?:\b|(?![a-z]))/iu.exec(text);
    if (m && Number(m[1]) > 0) return { prefix: `${Number(m[1])}m`, hours: Number(m[1]) / 60 };
    if (/\b(?:week|weekly)\b|每周|周额度|周/iu.test(text)) return { prefix: "7d", hours: 168 };
    if (/\b(?:month|monthly)\b|每月|月度|月/iu.test(text))
      return { prefix: isChineseLocale(locale) ? "月" : "mo", hours: 720 };
    if (/\b(?:day|daily)\b|每日|日额度/iu.test(text)) return { prefix: "1d", hours: 24 };
  }
  return null;
}

export function formatShortWindowPrefix(
  window: Pick<ProviderAccountQuotaWindow, "id" | "name">,
  locale: string,
): string | undefined {
  return parseWindowPeriod(window, locale)?.prefix;
}

function windowAppliesToModel(
  window: ProviderAccountQuotaWindow,
  modelId: string | undefined,
): "exact" | "general" | "excluded" {
  const normalized = modelId?.trim();
  if (!normalized) return "general";
  if (window.excludedModelIds?.includes(normalized)) return "excluded";
  if (window.modelId === normalized || window.includedModelIds?.includes(normalized))
    return "exact";
  return window.modelId || window.includedModelIds?.length ? "excluded" : "general";
}

function isFiniteRestrictionWindow(window: ProviderAccountQuotaWindow): boolean {
  if (window.unlimited) return false;
  if (window.kind === "informational") return false;
  return (
    readWindowRemainingPercent(window) !== null ||
    (window.remaining !== undefined && Number.isFinite(window.remaining))
  );
}

/** 选出当前模型最受约束且响应最快的主额度窗口（耗尽/低余量优先，其次短周期速率窗口）。 */
export function selectPrimaryOAuthWindow(
  windows: readonly ProviderAccountQuotaWindow[],
  modelId?: string,
): ProviderAccountQuotaWindow | null {
  if (!windows.length) return null;
  const scoped = windows
    .map((window) => ({ window, scope: windowAppliesToModel(window, modelId) }))
    .filter((entry) => entry.scope !== "excluded");
  const pool = scoped.length
    ? scoped
    : windows.map((window) => ({ window, scope: "general" as const }));
  const exactFinite = pool.filter(
    (entry) => entry.scope === "exact" && isFiniteRestrictionWindow(entry.window),
  );
  // 根因：供应商级摘要（未指定 modelId）若把单个子模型的低余量池与账号全局窗口混排，
  // 单模型池的临界余量会覆盖整个供应商的主窗口。修复：无 modelId 时优先账号全局窗口，
  // 仅在全为模型级窗口（如 Gemini/Antigravity）时回落模型级池。
  const accountWideFinite = !modelId?.trim()
    ? pool.filter(
        (entry) =>
          !entry.window.modelId &&
          !entry.window.includedModelIds?.length &&
          isFiniteRestrictionWindow(entry.window),
      )
    : [];
  const generalFinite = pool.filter((entry) => isFiniteRestrictionWindow(entry.window));
  const candidates = (
    exactFinite.length ? exactFinite : accountWideFinite.length ? accountWideFinite : generalFinite
  ).map((entry) => entry.window);
  if (!candidates.length) {
    return pool.find((entry) => entry.window.remaining !== undefined)?.window ?? null;
  }
  return [...candidates].sort((a, b) => {
    const pa = readWindowRemainingPercent(a);
    const pb = readWindowRemainingPercent(b);
    const aCritical = pa !== null && pa <= LOW_PERCENT_THRESHOLD;
    const bCritical = pb !== null && pb <= LOW_PERCENT_THRESHOLD;
    if (aCritical !== bCritical) return aCritical ? -1 : 1;
    if (aCritical && bCritical && pa !== null && pb !== null && pa !== pb) return pa - pb;
    const hasPctA = pa !== null;
    const hasPctB = pb !== null;
    if (hasPctA !== hasPctB) return hasPctA ? -1 : 1;
    const hoursA = parseWindowPeriod(a, "en")?.hours ?? Number.POSITIVE_INFINITY;
    const hoursB = parseWindowPeriod(b, "en")?.hours ?? Number.POSITIVE_INFINITY;
    if (hoursA !== hoursB) return hoursA - hoursB;
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    return (a.remaining ?? Number.POSITIVE_INFINITY) - (b.remaining ?? Number.POSITIVE_INFINITY);
  })[0]!;
}

function formatCompactCount(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    notation: value >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: value >= 100 ? 0 : 1,
  }).format(value);
}

export function formatQuotaCurrency(
  amount: number,
  currency: string | undefined,
  locale: string,
): string {
  const formatted = new Intl.NumberFormat(locale, {
    maximumFractionDigits: Math.abs(amount) >= 100 ? 1 : 2,
  }).format(amount);
  const code = currency?.trim().toUpperCase();
  if (code === "CNY" || code === "RMB") return `¥${formatted}`;
  if (code === "USD") return `$${formatted}`;
  if (code === "EUR") return `€${formatted}`;
  return code ? `${formatted} ${code}` : formatted;
}

function buildCompactBadge(parts: Omit<CompactQuotaBadge, "text">): CompactQuotaBadge {
  return {
    ...parts,
    text: [parts.prefix, parts.primary, parts.countBadge].filter(Boolean).join(" "),
  };
}

function windowToBadge(
  window: ProviderAccountQuotaWindow,
  locale: string,
  stale?: boolean,
): CompactQuotaBadge | null {
  const prefix = formatShortWindowPrefix(window, locale);
  const remainingPercent = readWindowRemainingPercent(window);
  const expiresAt = window.expiresAt ?? window.expiringAt;
  if (remainingPercent !== null) {
    return buildCompactBadge({
      ...(prefix ? { prefix } : {}),
      primary: formatPercentValue(remainingPercent),
      severity: severityFromPercent(remainingPercent),
      headroomScore: remainingPercent,
      ...(window.resetAt ? { resetAt: window.resetAt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(stale ? { stale: true } : {}),
    });
  }
  if (window.remaining !== undefined && Number.isFinite(window.remaining)) {
    const unitPrefix = prefix ?? (isChineseLocale(locale) ? "余" : undefined);
    return buildCompactBadge({
      ...(unitPrefix ? { prefix: unitPrefix } : {}),
      primary: formatCompactCount(window.remaining, locale),
      severity: window.remaining <= 0 ? "danger" : "normal",
      headroomScore: window.remaining > 0 ? 50 : 0,
      ...(window.resetAt ? { resetAt: window.resetAt } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(stale ? { stale: true } : {}),
    });
  }
  return null;
}

export function summarizeOAuthAccountQuota(
  quota: ProviderAccountQuota,
  locale: string,
  modelId?: string,
): CompactQuotaBadge | null {
  if (quota.status !== "ready" && !(quota.stale && (quota.windows.length || quota.balance))) {
    return null;
  }
  const primary = selectPrimaryOAuthWindow(quota.windows, modelId);
  if (primary) {
    const badge = windowToBadge(primary, locale, quota.stale);
    if (badge) return badge;
  }
  const trimmedBalance = quota.balance?.trim();
  if (trimmedBalance && trimmedBalance.length <= 20) {
    return buildCompactBadge({
      primary: trimmedBalance,
      severity: "normal",
      headroomScore: 50,
      ...(quota.stale ? { stale: true } : {}),
    });
  }
  return null;
}

/**
 * 多账号 OAuth 渠道摘要：选择当前可用账号中最宽裕的主窗口读数，并附账号数角标，
 * 让状态栏诚实反映账号池整体可用余量，悬停/点击明细则完整列出全部启用账号。
 */
export function summarizeOAuthChannelQuota(
  entries: readonly OAuthAccountQuotaEntry[],
  locale: string,
  modelId?: string,
): OAuthChannelQuotaSummary | null {
  const candidates: Array<{ connectionId: string; badge: CompactQuotaBadge }> = [];
  for (const entry of entries) {
    if (entry.account.enabled === false) continue;
    const badge = summarizeOAuthAccountQuota(entry.quota, locale, modelId);
    if (badge) candidates.push({ connectionId: entry.account.connectionId, badge });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.badge.headroomScore - a.badge.headroomScore);
  const best = candidates[0]!;
  const enabledCount = entries.filter((entry) => entry.account.enabled !== false).length;
  const countBadge = enabledCount > 1 ? `· ${enabledCount}` : undefined;
  return {
    selectedConnectionId: best.connectionId,
    totalAccounts: enabledCount,
    badge: countBadge ? buildCompactBadge({ ...best.badge, countBadge }) : best.badge,
  };
}

/** 仅匹配显式声明了该 modelId 作用域的独立额度窗口，用于模型选择器按模型行提示。 */
export function findModelQuotaBadge(
  entries: readonly OAuthAccountQuotaEntry[],
  modelId: string,
  locale: string,
): CompactQuotaBadge | null {
  const normalized = modelId.trim();
  if (!normalized) return null;
  const matches: CompactQuotaBadge[] = [];
  for (const entry of entries) {
    if (entry.account.enabled === false) continue;
    if (entry.quota.status !== "ready" && !entry.quota.stale) continue;
    const modelWindows = entry.quota.windows.filter(
      (window) =>
        isFiniteRestrictionWindow(window) &&
        (window.modelId === normalized || window.includedModelIds?.includes(normalized)),
    );
    const chosen = selectPrimaryOAuthWindow(modelWindows, normalized);
    if (!chosen) continue;
    const badge = windowToBadge(chosen, locale, entry.quota.stale);
    if (badge) matches.push(badge);
  }
  if (!matches.length) return null;
  matches.sort((a, b) => b.headroomScore - a.headroomScore);
  return matches[0]!;
}

/** 聚合支持官方余额查询的 API Key 快照；无公开接口或无可读数值时返回 null（状态栏自动隐藏）。 */
export function summarizeApiProviderQuota(
  snapshot: ProviderApiQuotaSnapshot,
  locale: string,
): CompactQuotaBadge | null {
  if (!snapshot.supported || !snapshot.items.length) return null;
  const readable = snapshot.items.filter(
    (item) =>
      item.status === "ready" ||
      (item.stale && (item.balance !== undefined || item.remaining !== undefined)),
  );
  if (!readable.length) return null;
  const anyStale = readable.some((item) => item.stale);
  const countBadge = snapshot.totalEnabledKeys > 1 ? `· ${snapshot.totalEnabledKeys}` : undefined;

  const balanceByCurrency = new Map<string, { sum: number; count: number }>();
  for (const item of readable) {
    if (item.balance !== undefined && Number.isFinite(item.balance)) {
      const code = (item.currency ?? "").trim().toUpperCase();
      const prev = balanceByCurrency.get(code) ?? { sum: 0, count: 0 };
      balanceByCurrency.set(code, { sum: prev.sum + item.balance, count: prev.count + 1 });
    }
  }
  if (balanceByCurrency.size > 0) {
    const [currency, bucket] = [...balanceByCurrency.entries()].sort(
      (a, b) => b[1].count - a[1].count || b[1].sum - a[1].sum,
    )[0]!;
    const severity: QuotaSeverity = bucket.sum <= 0 ? "danger" : "normal";
    return buildCompactBadge({
      primary: formatQuotaCurrency(bucket.sum, currency || undefined, locale),
      ...(countBadge ? { countBadge } : {}),
      severity,
      headroomScore: bucket.sum > 0 ? 50 : 0,
      ...(anyStale ? { stale: true } : {}),
    });
  }

  let remainingSum = 0;
  let limitSum = 0;
  let remainingCount = 0;
  let currency: string | undefined;
  let resetAt: string | undefined;
  for (const item of readable) {
    if (item.remaining !== undefined && Number.isFinite(item.remaining)) {
      remainingSum += item.remaining;
      remainingCount++;
      currency ??= item.currency;
      resetAt ??= item.resetAt;
      if (item.limit !== undefined && Number.isFinite(item.limit) && item.limit > 0) {
        limitSum += item.limit;
      }
    }
  }
  if (remainingCount > 0) {
    const percent =
      limitSum > 0 ? Math.max(0, Math.min(100, (remainingSum / limitSum) * 100)) : null;
    const severity: QuotaSeverity =
      percent !== null ? severityFromPercent(percent) : remainingSum <= 0 ? "danger" : "normal";
    return buildCompactBadge({
      primary: formatQuotaCurrency(remainingSum, currency, locale),
      ...(countBadge ? { countBadge } : {}),
      severity,
      headroomScore: percent ?? (remainingSum > 0 ? 50 : 0),
      ...(resetAt ? { resetAt } : {}),
      ...(anyStale ? { stale: true } : {}),
    });
  }
  return null;
}

export function formatQuotaResetCountdown(
  iso: string | undefined,
  locale: string,
  now = Date.now(),
): string | null {
  if (!iso) return null;
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) return null;
  const diffMs = target - now;
  const zh = isChineseLocale(locale);
  if (diffMs <= 0) return zh ? "即将重置" : "Resetting soon";
  const minsTotal = Math.ceil(diffMs / 60_000);
  const span =
    minsTotal < 60
      ? `${minsTotal}m`
      : minsTotal < 48 * 60
        ? `${Math.floor(minsTotal / 60)}h${minsTotal % 60 ? ` ${minsTotal % 60}m` : ""}`
        : `${Math.floor(minsTotal / 1440)}d${Math.floor((minsTotal % 1440) / 60) ? ` ${Math.floor((minsTotal % 1440) / 60)}h` : ""}`;
  return zh ? `${span} 后重置` : `Resets in ${span}`;
}
