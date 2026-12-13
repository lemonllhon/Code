import { useCallback, useMemo } from "react";
import { PieChart as PieChartIcon } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { UsageSurfaceCard } from "./UsageDashboardPrimitives.js";
import {
  USAGE_CHART_TOOLTIP_CLASS,
  UsageEmptyState,
  formatCompactTokenUsage,
  formatPercent,
} from "./UsageStatsUiParts.js";

const DONUT_CHART_MARGIN = {
  top: 4,
  right: 4,
  bottom: 4,
  left: 4,
} as const;

export interface UsageModelDistributionSlice {
  key: string;
  label: string;
  color: string;
  totalTokens: number;
  share: number;
}

export function UsageModelDistributionCard({
  title,
  description,
  slices,
  totalTokens,
  emptyTitle,
  emptyDescription,
  testId,
}: {
  title: string;
  description?: string;
  slices: readonly UsageModelDistributionSlice[];
  totalTokens: number;
  emptyTitle?: string;
  emptyDescription: string;
  testId?: string;
}) {
  const { intl, locale } = useLCodeIntl();
  const tokenUnit = intl.formatMessage({ id: "settings.usage.tokenUnit" });
  const chartConfig = useMemo<ChartConfig>(
    () =>
      Object.fromEntries(
        slices.map((slice) => [slice.key, { label: slice.label, color: slice.color }]),
      ),
    [slices],
  );

  const formatTooltipItem = useCallback(
    (value: unknown, _name: unknown, item: { color?: string; payload?: unknown }) => {
      const slice = item.payload as UsageModelDistributionSlice | undefined;
      const tokens = typeof value === "number" ? value : (slice?.totalTokens ?? 0);
      const share = slice?.share ?? 0;
      return (
        <>
          <span
            className="size-2 shrink-0 self-center rounded-full"
            style={{ backgroundColor: item.color ?? slice?.color }}
          />
          <div className="grid min-w-0 flex-1 gap-1">
            <div className="truncate text-foreground-subtle">{slice?.label ?? String(_name)}</div>
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-baseline gap-1 text-foreground">
                <span className="font-mono font-medium tabular-nums">
                  {formatCompactTokenUsage(locale, tokens)}
                </span>
                <span className="text-foreground-subtle">{tokenUnit}</span>
              </span>
              <span className="font-mono text-foreground-subtle tabular-nums">
                {formatPercent(locale, share)}
              </span>
            </div>
          </div>
        </>
      );
    },
    [locale, tokenUnit],
  );

  const tooltipContent = useMemo(
    () => (
      <ChartTooltipContent
        hideLabel
        indicator="line"
        className={USAGE_CHART_TOOLTIP_CLASS}
        formatter={formatTooltipItem}
      />
    ),
    [formatTooltipItem],
  );

  return (
    <UsageSurfaceCard
      testId={testId}
      icon={<PieChartIcon />}
      title={title}
      description={description}
    >
      {totalTokens <= 0 || slices.length === 0 ? (
        emptyTitle ? (
          <UsageEmptyState title={emptyTitle} description={emptyDescription} />
        ) : (
          <p className="py-10 text-center text-ui-sm text-foreground-subtle">{emptyDescription}</p>
        )
      ) : (
        <div className="grid gap-5 md:grid-cols-[minmax(0,224px)_minmax(0,1fr)] md:items-center">
          <div className="relative mx-auto h-52 w-full max-w-56 self-center md:h-56">
            <ChartContainer config={chartConfig} className="relative z-20 h-52 w-full md:h-56">
              <PieChart accessibilityLayer margin={DONUT_CHART_MARGIN}>
                <ChartTooltip cursor={false} content={tooltipContent} />
                <Pie
                  data={slices as UsageModelDistributionSlice[]}
                  dataKey="totalTokens"
                  nameKey="key"
                  innerRadius="58%"
                  outerRadius="88%"
                  paddingAngle={slices.length > 1 ? 2 : 0}
                  stroke="var(--color-card)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {slices.map((slice) => (
                    <Cell key={slice.key} fill={`var(--color-${slice.key})`} />
                  ))}
                </Pie>
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center px-8 text-center">
              <div className="max-w-full truncate font-mono text-ui-base font-semibold tabular-nums text-foreground">
                {formatCompactTokenUsage(locale, totalTokens)}
              </div>
              <div className="max-w-full truncate text-ui-xs text-foreground-subtle">
                {tokenUnit}
              </div>
            </div>
          </div>
          <div className="min-w-0 divide-y divide-border/60" role="list">
            {slices.map((slice) => (
              <div
                key={slice.key}
                className="space-y-1.5 py-2.5 first:pt-0 last:pb-0"
                role="listitem"
              >
                <div className="flex min-w-0 items-baseline justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="size-2.5 shrink-0 rounded-sm"
                      style={{ backgroundColor: slice.color }}
                    />
                    <span className="min-w-0 break-words font-mono text-ui-sm text-foreground">
                      {slice.label}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-baseline gap-2.5 font-mono tabular-nums">
                    <span className="text-ui-xs text-foreground-subtle">
                      {formatCompactTokenUsage(locale, slice.totalTokens)} {tokenUnit}
                    </span>
                    <span className="min-w-10 text-right text-ui-sm font-medium text-foreground">
                      {formatPercent(locale, slice.share)}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(2, Math.min(100, slice.share * 100))}%`,
                      backgroundColor: slice.color,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </UsageSurfaceCard>
  );
}
