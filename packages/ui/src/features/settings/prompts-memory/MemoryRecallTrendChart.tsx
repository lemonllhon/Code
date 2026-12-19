import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

export interface MemoryRecallDailyBucket {
  day: string;
  turns: number;
  injected: number;
}

/** 计算舒展的整数 Y 轴上限，避免小数值把柱子顶死在 100% 边界。 */
function resolveAxisScale(maxValue: number): { max: number; mid: number } {
  if (maxValue <= 0) return { max: 4, mid: 2 };
  if (maxValue <= 2) return { max: 2, mid: 1 };
  if (maxValue <= 4) return { max: 4, mid: 2 };
  const evenMax = Math.ceil(maxValue / 2) * 2;
  return { max: evenMax, mid: evenMax / 2 };
}

export function MemoryRecallTrendChart({
  buckets,
  hasRecalls30d,
}: {
  buckets: readonly MemoryRecallDailyBucket[];
  hasRecalls30d: boolean;
}) {
  const { intl } = useLCodeIntl();
  const maxInjected = buckets.reduce((acc, item) => Math.max(acc, item.injected), 0);
  const hasAnyBar = maxInjected > 0;
  const scale = resolveAxisScale(maxInjected);
  const lastIndex = buckets.length - 1;

  return (
    <TooltipProvider>
      <div
        data-testid="memory-recall-trend-chart"
        className="rounded-lg bg-surface/55 px-3.5 pt-6 pb-3"
      >
        <div className="flex min-w-0 items-stretch gap-2.5">
          {/* 左侧低对比 Y 轴刻度，与右侧三条参考虚线严格对齐 */}
          <div
            aria-hidden="true"
            className="flex h-32 w-6 shrink-0 flex-col justify-between pb-0.5 text-right font-mono text-ui-xs tabular-nums text-foreground-subtlest"
          >
            <span>{scale.max}</span>
            <span>{scale.mid}</span>
            <span>0</span>
          </div>

          <div className="relative min-w-0 flex-1">
            {/* 背景水平参考线（顶/中虚线 + 底实线基轴），不再给每一天画厚重方框 */}
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-32">
              <div className="absolute inset-x-0 top-0 border-t border-dashed border-border/60" />
              <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-border/55" />
              <div className="absolute inset-x-0 bottom-0 border-b border-border/90" />
            </div>

            {/* 7 天纤细柱列 */}
            <div className="relative grid h-32 grid-cols-7 items-end gap-1 sm:gap-2">
              {buckets.map((bucket) => {
                const heightPct =
                  bucket.injected > 0
                    ? Math.max(10, Math.min(100, Math.round((bucket.injected / scale.max) * 100)))
                    : 0;
                const tooltipText = `${bucket.day} · ${intl.formatMessage(
                  { id: "settings.memory.governance.turns" },
                  { count: bucket.turns },
                )} · ${intl.formatMessage(
                  { id: "settings.memory.governance.injected" },
                  { count: bucket.injected },
                )}`;

                return (
                  <Tooltip key={bucket.day}>
                    <TooltipTrigger asChild>
                      <div
                        tabIndex={0}
                        aria-label={tooltipText}
                        className="group flex h-full min-w-0 flex-col items-center justify-end rounded-md px-0.5 outline-none transition-colors hover:bg-hover/45 focus-visible:ring-2 focus-visible:ring-input-border-focused"
                      >
                        {bucket.injected > 0 ? (
                          <>
                            <span className="mb-1 shrink-0 font-mono text-ui-xs font-medium leading-none tabular-nums text-foreground">
                              {bucket.injected}
                            </span>
                            <span
                              aria-hidden="true"
                              className="w-4 max-w-full shrink-0 rounded-t-md transition-opacity group-hover:opacity-100 sm:w-6"
                              style={{
                                height: `${heightPct}%`,
                                background:
                                  "linear-gradient(to top, color-mix(in srgb, var(--color-usage-chart-1) 62%, transparent), var(--color-usage-chart-1))",
                              }}
                            />
                          </>
                        ) : (
                          <span
                            aria-hidden="true"
                            className="mb-px h-0.5 w-3.5 rounded-full bg-border/80 sm:w-5"
                          />
                        )}
                      </div>
                    </TooltipTrigger>
                    <TooltipContent sideOffset={6} className="font-mono text-ui-xs tabular-nums">
                      {tooltipText}
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>

            {/* 近 30 天无记录时，在图表坐标系内居中展示轻量空态说明，避免上方警告框+下方 7 个空砖块的双重噪音 */}
            {!hasAnyBar ? (
              <div className="pointer-events-none absolute inset-x-0 top-0 flex h-32 items-center justify-center px-3">
                <div className="max-w-md rounded-lg border border-border/70 bg-card/90 px-3.5 py-2 text-center shadow-xs">
                  <p className="text-ui-xs font-medium text-foreground">
                    {intl.formatMessage({
                      id: hasRecalls30d
                        ? "settings.memory.governance.noRecalls7d"
                        : "settings.memory.governance.noRecallsYet",
                    })}
                  </p>
                  <p className="mt-0.5 text-ui-xs text-foreground-subtle">
                    {intl.formatMessage({ id: "settings.memory.governance.chartEmptyHint" })}
                  </p>
                </div>
              </div>
            ) : null}

            {/* 底部 X 轴日期刻度 */}
            <div className="mt-2 grid grid-cols-7 gap-1 sm:gap-2">
              {buckets.map((bucket, index) => (
                <span
                  key={bucket.day}
                  className={cn(
                    "truncate text-center font-mono text-ui-xs tabular-nums",
                    index === lastIndex ? "font-medium text-foreground" : "text-foreground-subtle",
                  )}
                >
                  {bucket.day.slice(5)}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
