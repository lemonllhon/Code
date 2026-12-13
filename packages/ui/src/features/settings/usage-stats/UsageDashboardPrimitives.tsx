import type { ReactNode } from "react";
import { cn } from "@/shared/lib/utils.js";

export type UsageStatusTone = "success" | "destructive" | "warning" | "neutral";

const STATUS_BADGE_TONE_CLASSES: Record<UsageStatusTone, { badge: string; dot: string }> = {
  success: {
    badge: "border-success/25 bg-success/10 text-success",
    dot: "bg-success",
  },
  destructive: {
    badge: "border-destructive/25 bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
  warning: {
    badge: "border-warning/25 bg-warning/10 text-warning",
    dot: "bg-warning",
  },
  neutral: {
    badge: "border-border bg-surface text-foreground-subtle",
    dot: "bg-foreground-subtlest",
  },
};

export function UsageStatusBadge({
  tone = "neutral",
  children,
  className,
}: {
  tone?: UsageStatusTone;
  children: ReactNode;
  className?: string;
}) {
  const styles = STATUS_BADGE_TONE_CLASSES[tone];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2 py-0.5 text-ui-xs font-medium whitespace-nowrap",
        styles.badge,
        className,
      )}
    >
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", styles.dot)} />
      <span>{children}</span>
    </span>
  );
}

export function UsagePanelHeader({
  icon,
  title,
  description,
  actions,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {icon ? (
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-foreground-subtle [&_svg]:size-4"
          >
            {icon}
          </span>
        ) : null}
        <div className="min-w-0 flex-1">
          <h2 className="text-ui-lg font-medium text-foreground">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-ui-sm text-foreground-subtle">{description}</p>
          ) : null}
        </div>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function UsageSurfaceCard({
  icon,
  title,
  description,
  badge,
  action,
  footer,
  ariaLabel,
  testId,
  className,
  contentClassName,
  children,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const hasHeader = Boolean(title || description || action || badge);
  return (
    <section
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        "min-w-0 overflow-hidden rounded-xl border border-card-border bg-card",
        className,
      )}
    >
      {hasHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 px-4 py-3">
          <div className="flex min-w-0 flex-1 basis-40 items-start gap-2">
            {icon ? (
              <span
                aria-hidden="true"
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-foreground-subtle [&_svg]:size-4"
              >
                {icon}
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              {title ? (
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 break-words text-ui-base font-medium text-foreground">
                    {title}
                  </h3>
                  {badge}
                </div>
              ) : null}
              {description ? (
                <p className="mt-0.5 text-ui-sm text-foreground-subtle">{description}</p>
              ) : null}
            </div>
          </div>
          {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
        </div>
      ) : null}
      <div className={cn("min-w-0 p-4", contentClassName)}>{children}</div>
      {footer ? (
        <div className="border-t border-border/70 bg-surface/40 px-4 py-2.5 text-ui-xs text-foreground-subtle">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

export interface UsageLifetimeSummaryItem {
  id: string;
  label: string;
  value: string;
  icon?: ReactNode;
}

export function UsageLifetimeSummaryCard({
  items,
  footnote,
  testId,
}: {
  items: readonly UsageLifetimeSummaryItem[];
  footnote?: string;
  testId?: string;
}) {
  return (
    <section
      data-testid={testId}
      className="min-w-0 overflow-hidden rounded-xl border border-card-border bg-card"
    >
      {/* 手机 2 列时首项跨两列，其余 4 项组成整齐 2×2；桌面 5 列均分，所有断点均无残缺尾格。 */}
      <dl className="grid grid-cols-2 gap-px bg-border/70 lg:grid-cols-5">
        {items.map((item, index) => (
          <div
            key={item.id}
            className={cn(
              "flex min-w-0 flex-col justify-between gap-1.5 bg-card px-4 py-3.5",
              index === 0 && "col-span-2 lg:col-span-1",
            )}
          >
            <dt className="flex min-w-0 items-center gap-1.5 text-ui-sm text-foreground-subtle">
              {item.icon ? (
                <span
                  aria-hidden="true"
                  className="shrink-0 text-foreground-subtlest [&_svg]:size-3.5"
                >
                  {item.icon}
                </span>
              ) : null}
              <span className="min-w-0 break-words">{item.label}</span>
            </dt>
            <dd
              className={cn(
                "min-w-0 break-words font-mono text-ui-lg tabular-nums text-foreground",
                index === 0 ? "font-semibold" : "font-medium",
              )}
            >
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
      {footnote ? (
        <p className="border-t border-border/70 bg-surface/40 px-4 py-2.5 text-ui-xs text-foreground-subtle">
          {footnote}
        </p>
      ) : null}
    </section>
  );
}

export interface UsageChartLegendItem {
  key: string;
  label: string;
  color: string;
}

export function UsageChartLegend({ items }: { items: readonly UsageChartLegendItem[] }) {
  if (!items.length) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3.5 gap-y-1.5" role="list">
      {items.map((item) => (
        <div
          key={item.key}
          className="flex min-w-0 max-w-full items-center gap-1.5 text-ui-sm"
          role="listitem"
        >
          <span
            aria-hidden="true"
            className="size-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: item.color }}
          />
          <span className="min-w-0 break-words text-foreground-subtle">{item.label}</span>
        </div>
      ))}
    </div>
  );
}
