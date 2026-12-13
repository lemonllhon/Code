import type { ReactNode } from "react";
import { cn } from "@/shared/lib/utils.js";

export function SettingsResourceGroupHeader({
  actions,
  count,
  hint,
  title,
}: {
  actions?: ReactNode;
  count: number;
  hint?: ReactNode;
  title: string;
}) {
  const heading = (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <h3 className="flex min-h-7 items-center gap-2 text-ui-base font-medium text-foreground">
        <span className="truncate">{title}</span>
        <span className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle">
          {count}
        </span>
      </h3>
      {hint ? <span className="text-ui-sm text-foreground-subtle">{hint}</span> : null}
    </div>
  );
  return actions ? (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {heading}
      {actions}
    </div>
  ) : (
    heading
  );
}

export function SettingsResourceList<T>({
  className,
  getKey,
  items,
  renderItem,
}: {
  className?: string;
  getKey: (item: T) => string;
  items: readonly T[];
  renderItem: (item: T) => ReactNode;
}) {
  if (items.length === 0) return null;
  return (
    <div className={cn("overflow-hidden rounded-xl border border-card-border bg-card", className)}>
      {items.map((item, index) => (
        <div key={getKey(item)}>
          {index > 0 ? <div className="h-px bg-border/70" aria-hidden="true" /> : null}
          {renderItem(item)}
        </div>
      ))}
    </div>
  );
}
