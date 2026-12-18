import { Clock3, Gauge } from "lucide-react";
import type { AppUsageHourlyActivity, AppUsageModelUsage } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { UsageSurfaceCard } from "./UsageDashboardPrimitives.js";

function heatLevelClass(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return "bg-surface/70";
  const ratio = count / maxCount;
  if (ratio > 0.75) return "bg-primary";
  if (ratio > 0.5) return "bg-primary/75";
  if (ratio > 0.25) return "bg-primary/45";
  return "bg-primary/20";
}

export function UsageHourlyHeatmap({
  hourlyActivity,
  models,
}: {
  hourlyActivity?: AppUsageHourlyActivity;
  models: readonly AppUsageModelUsage[];
}) {
  const { intl, locale } = useLCodeIntl();
  const num = (v: number) => new Intl.NumberFormat(locale).format(v);
  const modelsWithTtft = models
    .filter((m) => m.ttftP50Ms != null || m.ttftP90Ms != null)
    .slice(0, 8);
  const hasHeatmap = Boolean(hourlyActivity && hourlyActivity.maxCount > 0);
  if (!hasHeatmap && modelsWithTtft.length === 0) return null;

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {hasHeatmap && hourlyActivity ? (
        <UsageSurfaceCard
          icon={<Clock3 />}
          title={intl.formatMessage({ id: "settings.usage.hourlyHeatmapTitle" })}
          description={
            hourlyActivity.peakWeekday !== null && hourlyActivity.peakHour !== null
              ? intl.formatMessage(
                  { id: "settings.usage.hourlyHeatmapPeak" },
                  {
                    weekday: intl.formatMessage({
                      id: `settings.usage.weekday.${hourlyActivity.peakWeekday}`,
                    }),
                    hour: String(hourlyActivity.peakHour).padStart(2, "0"),
                    count: num(hourlyActivity.maxCount),
                  },
                )
              : undefined
          }
        >
          <div data-testid="usage-hourly-heatmap" className="space-y-1.5 overflow-x-auto">
            {hourlyActivity.matrix.map((hours, weekday) => (
              <div key={weekday} className="flex items-center gap-1.5">
                <span className="w-7 shrink-0 text-ui-xs text-foreground-subtle">
                  {intl.formatMessage({ id: `settings.usage.weekday.${weekday}` })}
                </span>
                <div className="grid min-w-[336px] flex-1 grid-cols-24 gap-0.5">
                  {hours.map((count, hour) => (
                    <span
                      key={hour}
                      title={`${String(hour).padStart(2, "0")}:00 · ${count}`}
                      className={cn(
                        "h-3.5 rounded-[3px] transition-colors",
                        heatLevelClass(count, hourlyActivity.maxCount),
                      )}
                    />
                  ))}
                </div>
              </div>
            ))}
            <div className="flex justify-between pl-8 text-ui-xs font-mono text-foreground-subtlest">
              <span>00:00</span>
              <span>06:00</span>
              <span>12:00</span>
              <span>18:00</span>
              <span>23:00</span>
            </div>
          </div>
        </UsageSurfaceCard>
      ) : null}

      {modelsWithTtft.length > 0 ? (
        <UsageSurfaceCard
          icon={<Gauge />}
          title={intl.formatMessage({ id: "settings.usage.modelLatencyTitle" })}
        >
          <div data-testid="usage-model-ttft-table" className="divide-y divide-border/60">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 pb-1.5 text-ui-xs text-foreground-subtle">
              <span>Model</span>
              <span className="text-right">
                {intl.formatMessage({ id: "settings.usage.ttftP50" })}
              </span>
              <span className="text-right">
                {intl.formatMessage({ id: "settings.usage.ttftP90" })}
              </span>
            </div>
            {modelsWithTtft.map((model) => (
              <div
                key={model.modelId ?? "unknown"}
                className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 py-1.5 text-ui-xs"
              >
                <span className="truncate font-mono text-foreground">
                  {model.modelId ?? "unknown"}
                </span>
                <span className="font-mono tabular-nums text-foreground">
                  {model.ttftP50Ms != null ? `${num(Math.round(model.ttftP50Ms))} ms` : "--"}
                </span>
                <span className="font-mono tabular-nums text-foreground-subtle">
                  {model.ttftP90Ms != null ? `${num(Math.round(model.ttftP90Ms))} ms` : "--"}
                </span>
              </div>
            ))}
          </div>
        </UsageSurfaceCard>
      ) : null}
    </div>
  );
}
