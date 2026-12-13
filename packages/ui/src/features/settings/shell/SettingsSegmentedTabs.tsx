import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { cn } from "@/shared/lib/utils.js";

export interface SettingsSegmentedTabItem<TValue extends string> {
  label: ReactNode;
  value: TValue;
  ariaLabel?: string;
  count?: number;
  disabled?: boolean;
  testId?: string;
}

/** 设置详情页共用的紧凑分段切换，带语义边框轨道与 pill/bar 两种形态，适配 8 套主题。 */
export function SettingsSegmentedTabs<TValue extends string>({
  items,
  value,
  onValueChange,
  variant = "pill",
  ariaLabel,
  className,
  listClassName,
  children,
}: {
  items: readonly SettingsSegmentedTabItem<TValue>[];
  value: TValue;
  onValueChange: (value: TValue) => void;
  variant?: "pill" | "bar";
  ariaLabel?: string;
  className?: string;
  listClassName?: string;
  children?: ReactNode;
}) {
  const isBar = variant === "bar";
  return (
    <Tabs
      value={value}
      onValueChange={(nextValue) => onValueChange(nextValue as TValue)}
      className={cn("gap-0", className)}
    >
      <TabsList
        aria-label={ariaLabel}
        className={cn(
          "inline-flex h-auto min-h-8 w-fit max-w-full flex-wrap items-center gap-0.5 border border-border bg-surface p-0.5",
          isBar ? "rounded-xl" : "rounded-full",
          listClassName,
        )}
      >
        {items.map((item) => (
          <TabsTrigger
            key={item.value}
            value={item.value}
            aria-label={item.ariaLabel}
            disabled={item.disabled}
            data-testid={item.testId}
            className={cn(
              "min-h-7 flex-none gap-1.5 border border-transparent bg-transparent px-2.5 text-ui-sm font-medium text-foreground-subtle transition-colors hover:text-foreground data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none",
              isBar ? "rounded-lg px-3 py-1" : "rounded-full",
            )}
          >
            <span>{item.label}</span>
            {typeof item.count === "number" ? (
              <span className="rounded-sm bg-background/70 px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle">
                {item.count}
              </span>
            ) : null}
          </TabsTrigger>
        ))}
      </TabsList>
      {children}
    </Tabs>
  );
}
