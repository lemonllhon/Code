import { useCallback, useId, useMemo } from "react";
import { TrendingUp } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { UsageSurfaceCard } from "./UsageDashboardPrimitives.js";
import {
  USAGE_CHART_TOOLTIP_CLASS,
  formatCompactNumber,
  formatCompactTokenUsage,
  formatDay,
  formatFullDay,
} from "./UsageStatsUiParts.js";

export function ProviderUsageChart({ snapshot }: { snapshot: ProviderUsageSnapshot }) {
  const { intl, locale } = useLCodeIntl();
  const gradientId = useId().replace(/:/g, "");
  const title = intl.formatMessage({ id: "settings.oauthUsage.daily" });
  const tokenUnit = intl.formatMessage({ id: "settings.usage.tokenUnit" });
  const seriesLabel = intl.formatMessage({ id: "settings.oauthUsage.tokens" });

  const chartData = useMemo(
    () =>
      snapshot.daily.map((day) => ({
        ...day,
        totalTokens: day.requestCount > 0 && day.knownUsageRequests === 0 ? null : day.totalTokens,
      })),
    [snapshot.daily],
  );
  const chartConfig = useMemo(
    () => ({
      totalTokens: {
        label: seriesLabel,
        color: "var(--color-usage-chart-1)",
      },
    }),
    [seriesLabel],
  );
  const formatTooltipLabel = useCallback(
    (_: unknown, payload: readonly { payload?: unknown }[]) => {
      const row = payload[0]?.payload as { date?: string } | undefined;
      return row?.date ? formatFullDay(locale, row.date) : "";
    },
    [locale],
  );
  const formatTooltipItem = useCallback(
    (value: unknown) => {
      const numeric = typeof value === "number" ? value : Number(value);
      return (
        <>
          <span
            className="size-2 shrink-0 self-center rounded-full"
            style={{ backgroundColor: "var(--color-usage-chart-1)" }}
          />
          <div className="flex flex-1 items-center justify-between gap-3">
            <span className="text-foreground-subtle">{seriesLabel}</span>
            <span className="flex items-baseline gap-1 text-foreground">
              <span className="font-mono font-medium tabular-nums">
                {Number.isFinite(numeric) ? formatCompactTokenUsage(locale, numeric) : "--"}
              </span>
              <span className="text-foreground-subtle">{tokenUnit}</span>
            </span>
          </div>
        </>
      );
    },
    [locale, seriesLabel, tokenUnit],
  );

  const rangeTotal = snapshot.summary.knownUsageRequests
    ? `${formatCompactTokenUsage(locale, snapshot.summary.totalTokens)} ${tokenUnit}`
    : null;

  return (
    <UsageSurfaceCard
      ariaLabel={title}
      icon={<TrendingUp />}
      title={title}
      action={
        rangeTotal ? (
          <span className="rounded-md bg-surface px-2 py-0.5 font-mono text-ui-xs font-medium tabular-nums text-foreground-subtle">
            {rangeTotal}
          </span>
        ) : null
      }
    >
      <ChartContainer className="h-56 w-full" config={chartConfig}>
        <AreaChart
          accessibilityLayer
          data={chartData}
          margin={{ top: 10, right: 16, bottom: 0, left: 0 }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--color-totalTokens)" stopOpacity={0.28} />
              <stop offset="100%" stopColor="var(--color-totalTokens)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--color-border)" strokeDasharray="3 3" />
          <XAxis
            dataKey="date"
            axisLine={false}
            tickLine={false}
            tickMargin={8}
            tickFormatter={(date) => formatDay(locale, String(date))}
            minTickGap={30}
          />
          <YAxis
            width={48}
            axisLine={false}
            tickLine={false}
            tickFormatter={(value) => formatCompactNumber(locale, Number(value))}
          />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                className={USAGE_CHART_TOOLTIP_CLASS}
                labelFormatter={formatTooltipLabel}
                formatter={formatTooltipItem}
              />
            }
          />
          <Area
            type="monotone"
            dataKey="totalTokens"
            stroke="var(--color-totalTokens)"
            fill={`url(#${gradientId})`}
            strokeWidth={2}
            dot={snapshot.daily.length < 8 ? { r: 3.5, strokeWidth: 0 } : false}
            activeDot={{ r: 4.5 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ChartContainer>
    </UsageSurfaceCard>
  );
}
