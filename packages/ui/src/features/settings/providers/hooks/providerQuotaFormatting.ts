export function isChineseLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

export function formatPercentValue(percent: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  return clamped > 0 && clamped < 1
    ? `${Math.max(0.1, Number(clamped.toFixed(1)))}%`
    : `${Math.round(clamped)}%`;
}

export function formatCompactCount(value: number, locale: string): string {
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
