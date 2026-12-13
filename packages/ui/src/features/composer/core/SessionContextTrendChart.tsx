import { CartesianGrid, Legend, Line, LineChart, ReferenceDot, XAxis, YAxis } from "recharts";
import type { SessionUsageState } from "@lcode/shared/lcode-protocol-v4";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatCompactTokenNumber } from "@/shared/lib/tokenNumberFormat.js";

export function SessionContextTrendChart({
  trend,
  disconnected = false,
}: {
  trend: NonNullable<SessionUsageState["contextTrend"]>;
  disconnected?: boolean;
}) {
  const { intl, locale } = useLCodeIntl();
  const data = trend.samples.map((sample, index) => ({
    ...sample,
    index,
    thresholdTokens:
      sample.contextPolicy?.enabled === false
        ? null
        : (sample.contextPolicy?.thresholdTokens ?? null),
  }));
  const threshold = intl.formatMessage({ id: "settings.providerManagement.threshold" });
  const used = intl.formatMessage({ id: "chat.contextTrend.used" });
  const capacity = intl.formatMessage({ id: "chat.contextTrend.capacity" });
  const dense = data.length > 24;
  // 独立采样只隐藏连线；Recharts 默认白色 Dot 还会继承零透明描边，必须单独设置主题色与不透明度。
  // 参考基线（阈值/容量）在密集采样时收小半径，突出占用 Token 主序列，避免三排粗圆点互相拥挤。
  const dot = (series: string, reference = false) => ({
    r: reference ? (dense ? 1.5 : 2.5) : dense ? 2.5 : 3.5,
    strokeWidth: reference ? 0 : 1,
    fill: `var(--color-${series})`,
    stroke: `var(--color-${series})`,
    strokeOpacity: 1,
    fillOpacity: 1,
  });
  return (
    <ChartContainer
      className="h-56 min-w-0 w-full max-w-full"
      config={{
        usedTokens: { label: used, color: "var(--color-usage-chart-2)" },
        maxTokens: { label: capacity, color: "var(--color-usage-chart-3)" },
        thresholdTokens: { label: threshold, color: "var(--color-usage-chart-1)" },
      }}
    >
      <LineChart accessibilityLayer data={data} margin={{ top: 10, right: 12, left: 4, bottom: 4 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" strokeOpacity={0.4} />
        <Legend
          content={
            <div className="flex flex-wrap justify-center gap-x-5 gap-y-1.5 pt-3 text-ui-xs text-foreground-subtle">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-4 border-t-2 border-dashed"
                  style={{ borderColor: "var(--color-usage-chart-1)" }}
                />
                {threshold}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-4 border-t-2"
                  style={{ borderColor: "var(--color-usage-chart-2)" }}
                />
                {used}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="w-4 border-t-2 border-dashed"
                  style={{ borderColor: "var(--color-usage-chart-3)" }}
                />
                {capacity}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: "var(--color-usage-chart-4)" }}
                />
                {intl.formatMessage({ id: "chat.contextTrend.compact" })}
              </span>
            </div>
          }
        />
        <XAxis
          dataKey="index"
          minTickGap={48}
          tickLine={false}
          axisLine={false}
          tickMargin={6}
          tickFormatter={(index) => {
            const sample = data[Number(index)];
            return sample
              ? new Date(sample.timestamp).toLocaleTimeString(locale, {
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "";
          }}
        />
        <YAxis
          width={52}
          tickLine={false}
          axisLine={false}
          tickMargin={4}
          tickFormatter={(value) => formatCompactTokenNumber(locale, Number(value))}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) =>
                payload?.[0]?.payload?.timestamp
                  ? new Date(payload[0].payload.timestamp as number).toLocaleString(locale)
                  : ""
              }
            />
          }
        />
        <Line
          type="linear"
          dataKey="usedTokens"
          stroke="var(--color-usedTokens)"
          strokeWidth={2}
          strokeOpacity={disconnected ? 0 : 1}
          dot={dot("usedTokens")}
          activeDot={{ ...dot("usedTokens"), r: 5 }}
          isAnimationActive={false}
        />
        <Line
          type="stepAfter"
          dataKey="thresholdTokens"
          stroke="var(--color-thresholdTokens)"
          strokeWidth={1.5}
          strokeDasharray="3 3"
          strokeOpacity={disconnected ? 0 : 1}
          dot={dot("thresholdTokens", true)}
          activeDot={{ ...dot("thresholdTokens"), r: 4.5 }}
          connectNulls={false}
          isAnimationActive={false}
        />
        <Line
          type="stepAfter"
          dataKey="maxTokens"
          stroke="var(--color-maxTokens)"
          strokeWidth={1.5}
          strokeDasharray="4 4"
          strokeOpacity={disconnected ? 0 : 1}
          dot={dot("maxTokens", true)}
          activeDot={{ ...dot("maxTokens"), r: 4.5 }}
          connectNulls={false}
          isAnimationActive={false}
        />
        {data
          .filter((sample) => sample.kind === "compact")
          .map((sample) => (
            <ReferenceDot
              key={sample.id}
              x={sample.index}
              y={sample.usedTokens}
              r={4}
              fill="var(--color-usage-chart-4)"
              stroke="none"
            />
          ))}
      </LineChart>
    </ChartContainer>
  );
}
