import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatCompactTokenNumber } from "@/shared/lib/tokenNumberFormat.js";

export const USAGE_STATS_TABS_LIST_CLASS =
  "flex min-h-7 rounded-full border border-border/70 bg-surface p-0.5";
// 原因：统计页分段曾覆盖共享 Tabs 的选中颜色，导致选中与容器几乎无法区分。
export const USAGE_STATS_TABS_TRIGGER_CLASS =
  "min-h-6 flex-none justify-center rounded-full border-transparent bg-transparent px-2.5 py-0 text-ui-sm font-medium text-foreground-subtle data-active:border-transparent data-active:bg-selected data-active:text-foreground data-active:shadow-none";

// OAuth 内部视图切换采用圆角矩形分段（rounded-xl → rounded-lg），避免手机端多行英文被胶囊裁成臃肿椭圆。
export const USAGE_VIEW_TABS_LIST_CLASS =
  "grid w-full grid-cols-3 gap-1 rounded-xl border border-border bg-surface p-1 sm:inline-flex sm:w-fit";
export const USAGE_VIEW_TABS_TRIGGER_CLASS =
  "min-h-8 min-w-0 flex-1 justify-center gap-1.5 rounded-lg border-0 bg-transparent px-3 py-1.5 text-ui-sm font-medium whitespace-normal text-foreground-subtle transition-colors duration-75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused data-active:bg-selected data-active:text-foreground data-active:shadow-none sm:flex-none sm:whitespace-nowrap";

export const USAGE_CHART_TOOLTIP_CLASS =
  "border-popover-border bg-popover text-popover-foreground shadow-md";

export function formatCompactNumber(locale: string, value: number): string {
  if (!Number.isFinite(value)) {
    return "--";
  }
  return new Intl.NumberFormat(locale, {
    notation: value >= 1000 ? "compact" : "standard",
    maximumFractionDigits: value >= 1000 ? 1 : 0,
  }).format(value);
}

export function formatCompactTokenUsage(locale: string, value: number): string {
  return formatCompactTokenNumber(locale, value);
}

export function formatSummaryCompactTokenUsage(locale: string, value: number): string {
  const formatted = formatCompactTokenUsage(locale, value);

  // 通用紧凑格式会把中文单位直接贴在数字后；摘要卡片与相邻的时长、天数指标统一保留单位间距。
  return locale.startsWith("zh") ? formatted.replace(/(?<=\d)(?=[万亿])/u, " ") : formatted;
}

export function formatUsageDays(
  days: number,
  intl: ReturnType<typeof useLCodeIntl>["intl"],
  locale: string,
): string {
  return `${formatCompactNumber(locale, days)} ${intl.formatMessage({
    id: "settings.usage.duration.day",
  })}`;
}

export function formatUsageDuration(
  durationMs: number,
  intl: ReturnType<typeof useLCodeIntl>["intl"],
): string {
  const totalMinutes = Math.max(0, Math.floor(durationMs / 60_000));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days} ${intl.formatMessage({ id: "settings.usage.duration.day" })}`);
  }
  if (hours > 0) {
    parts.push(`${hours} ${intl.formatMessage({ id: "settings.usage.duration.hour" })}`);
  }
  if (minutes > 0 || parts.length === 0) {
    parts.push(`${minutes} ${intl.formatMessage({ id: "settings.usage.duration.minute" })}`);
  }
  return parts.join(" ");
}

export function formatPercent(locale: string, value: number): string {
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: value >= 0.1 ? 0 : 1,
  }).format(value);
}

export function formatDay(locale: string, dateKey: string | null): string {
  if (!dateKey) {
    return "--";
  }
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    // BigModel monitor 接口偶尔返回空字符串或非 yyyy-MM-dd 格式的日期,
    // 之前直接交给 Intl.DateTimeFormat 会抛 RangeError 把整个图表炸掉。
    return dateKey;
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatFullDay(locale: string, dateKey: string | null): string {
  if (!dateKey) {
    return "--";
  }
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return dateKey;
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
}

export function formatMonth(locale: string, dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return dateKey.slice(5, 7);
  }
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    month: "short",
  }).format(date);
}

export function resolveModelLabel(
  intl: ReturnType<typeof useLCodeIntl>["intl"],
  modelId: string | null,
): string {
  return modelId?.trim() || intl.formatMessage({ id: "settings.usage.unknownModel" });
}

export function UsageEmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border bg-card px-4 py-10 text-center">
      <div className="text-ui-base font-medium text-foreground">{title}</div>
      <div className="mt-1.5 text-ui-sm text-foreground-subtle">{description}</div>
    </div>
  );
}
