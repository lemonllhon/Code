import { useCallback, useMemo } from "react";
import { Layers } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getAppUsageModelChartColor } from "./appUsageChartPalette.js";
import { UsageChartLegend, UsageSurfaceCard } from "./UsageDashboardPrimitives.js";
import {
  UsageModelDistributionCard,
  type UsageModelDistributionSlice,
} from "./UsageModelDistributionCard.js";
import {
  USAGE_CHART_TOOLTIP_CLASS,
  formatCompactNumber,
  formatCompactTokenUsage,
  formatDay,
  formatFullDay,
} from "./UsageStatsUiParts.js";

const identity = (provider: string, model: string | null) => JSON.stringify([provider, model]);

export function ProviderModelUsageChart({
  snapshot,
  providerLabel,
}: {
  snapshot: ProviderUsageSnapshot;
  providerLabel: (id: string) => string;
}) {
  const { intl, locale } = useLCodeIntl();
  const m = useCallback(
    (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` }),
    [intl],
  );
  const tokenUnit = intl.formatMessage({ id: "settings.usage.tokenUnit" });

  const { models, config, days, pieSlices, totalPieTokens } = useMemo(() => {
    const resolvedModels = snapshot.models.map((group, index) => ({
      ...group,
      key: `model-${index}`,
      identity: identity(group.providerId, group.modelId),
      label: `${providerLabel(group.providerId)} · ${group.modelId ?? m("unknown")}`,
      color: getAppUsageModelChartColor(index),
    }));
    const chartConfig = Object.fromEntries(
      resolvedModels.map((model) => [model.key, { label: model.label, color: model.color }]),
    );
    const byDay = new Map(
      snapshot.dailyModels?.map((day) => [
        `${day.date}:${identity(day.providerId, day.modelId)}`,
        day,
      ]),
    );
    const dailyRows = snapshot.daily.map((day) => ({
      date: day.date,
      ...Object.fromEntries(
        resolvedModels.map((model) => {
          const entry = byDay.get(`${day.date}:${model.identity}`);
          return [
            model.key,
            entry && entry.requestCount > 0 && entry.knownUsageRequests === 0
              ? null
              : (entry?.totalTokens ?? 0),
          ];
        }),
      ),
    }));
    const positiveModels = resolvedModels.filter(
      (model) => model.knownUsageRequests > 0 && model.totalTokens > 0,
    );
    const total = positiveModels.reduce((sum, model) => sum + model.totalTokens, 0);
    const slices: UsageModelDistributionSlice[] = positiveModels.map((model) => ({
      key: model.key,
      label: model.label,
      color: model.color,
      totalTokens: model.totalTokens,
      share: total > 0 ? model.totalTokens / total : 0,
    }));
    return {
      models: resolvedModels,
      config: chartConfig,
      days: dailyRows,
      pieSlices: slices,
      totalPieTokens: total,
    };
  }, [m, providerLabel, snapshot.daily, snapshot.dailyModels, snapshot.models]);

  const formatTooltipLabel = useCallback(
    (_: unknown, payload: readonly { payload?: unknown }[]) => {
      const row = payload[0]?.payload as { date?: string } | undefined;
      return row?.date ? formatFullDay(locale, row.date) : "";
    },
    [locale],
  );
  const formatTooltipItem = useCallback(
    (value: unknown, name: unknown, item: { color?: string }) => {
      const itemName = String(name);
      const label = config[itemName]?.label ?? itemName;
      const color = item.color ?? config[itemName]?.color ?? "var(--color-usage-chart-1)";
      const numeric = typeof value === "number" ? value : Number(value);
      return (
        <>
          <span
            className="size-2 shrink-0 self-center rounded-full"
            style={{ backgroundColor: color }}
          />
          <div className="flex flex-1 items-center justify-between gap-3">
            <span className="text-foreground-subtle">{label}</span>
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
    [config, locale, tokenUnit],
  );

  return (
    <div className="min-w-0 space-y-5" data-testid="oauth-model-usage">
      <UsageSurfaceCard icon={<Layers />} title={m("modelTrend")}>
        {snapshot.dailyModels === undefined ? (
          <p className="text-ui-sm text-foreground-subtle">{m("overviewUnavailable")}</p>
        ) : (
          <div>
            <UsageChartLegend items={models} />
            <ChartContainer config={config} className="h-56 w-full">
              <AreaChart
                accessibilityLayer
                data={days}
                margin={{ top: 8, right: 16, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  vertical={false}
                  stroke="var(--color-border)"
                  strokeDasharray="3 3"
                />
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
                  tickFormatter={(tokens) => formatCompactNumber(locale, Number(tokens))}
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
                {models.map((model) => (
                  <Area
                    key={model.key}
                    type="monotone"
                    dataKey={model.key}
                    stackId="tokens"
                    stroke={model.color}
                    fill={model.color}
                    fillOpacity={0.24}
                    strokeWidth={1.75}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ChartContainer>
          </div>
        )}
      </UsageSurfaceCard>

      <UsageModelDistributionCard
        title={m("modelDistribution")}
        description={m("modelKnownOnly")}
        slices={pieSlices}
        totalTokens={totalPieTokens}
        emptyDescription={m("noKnownModelUsage")}
      />
    </div>
  );
}
