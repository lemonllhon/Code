import type { ReactNode } from "react";
import { Activity } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { UsageSurfaceCard } from "./UsageDashboardPrimitives.js";
import {
  HEATMAP_LEVEL_STYLES,
  HeatmapColumn,
  type HeatmapDisplayColumn,
  type TokenActivityMode,
} from "./UsageHeatmapCells.js";
import {
  USAGE_STATS_TABS_LIST_CLASS,
  USAGE_STATS_TABS_TRIGGER_CLASS,
} from "./UsageStatsUiParts.js";

const TOKEN_ACTIVITY_MODES: readonly TokenActivityMode[] = ["daily", "weekly", "cumulative"];

export interface HeatmapMonthLabel {
  key: string;
  label: string;
  span: number;
}

export function UsageTokenActivityCard({
  mode,
  onModeChange,
  columns,
  months,
  cardTestId,
  gridTestId,
  details,
  footer,
}: {
  mode: TokenActivityMode;
  onModeChange: (mode: TokenActivityMode) => void;
  columns: readonly HeatmapDisplayColumn[];
  months: readonly HeatmapMonthLabel[];
  cardTestId?: string;
  gridTestId?: string;
  details?: ReactNode;
  footer?: ReactNode;
}) {
  const { intl } = useLCodeIntl();
  // 列宽使用可收缩的 1fr，桌面、Web 和手机端在同一容器内完整展示 52 周，不产生第二横向滚动区。
  const gridStyle = {
    gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
  };

  return (
    <UsageSurfaceCard
      testId={cardTestId}
      icon={<Activity />}
      title={intl.formatMessage({ id: "settings.usage.heatmapTitle" })}
      action={
        <Tabs
          value={mode}
          onValueChange={(value) => onModeChange(value as TokenActivityMode)}
          className="shrink-0"
        >
          <TabsList className={USAGE_STATS_TABS_LIST_CLASS}>
            {TOKEN_ACTIVITY_MODES.map((option) => (
              <TabsTrigger
                key={option}
                value={option}
                onClick={() => onModeChange(option)}
                className={USAGE_STATS_TABS_TRIGGER_CLASS}
              >
                {intl.formatMessage({ id: `settings.usage.heatmap.range.${option}` })}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      }
      footer={footer}
      contentClassName="space-y-3"
    >
      {/* 保留 bg-surface 凹槽容器以维持圆角层级（xl → lg）及零用量格在八套主题下的对比度。 */}
      <div className="rounded-lg bg-surface px-2.5 py-3 sm:px-3.5">
        <div
          className="grid w-full gap-x-px sm:gap-x-0.5"
          style={gridStyle}
          data-testid={gridTestId}
        >
          {columns.map((column) => (
            <HeatmapColumn key={column.key} column={column} mode={mode} />
          ))}
        </div>
        <div className="mt-2.5 grid w-full gap-x-px sm:gap-x-0.5" style={gridStyle}>
          {months.map((label) => (
            <div
              key={label.key}
              data-usage-heatmap-month-label
              className="min-w-0 truncate text-ui-xs text-foreground-subtle"
              style={{ gridColumn: `span ${label.span}` }}
            >
              {label.label}
            </div>
          ))}
        </div>
        <div className="mt-2.5 flex items-center justify-end gap-1.5 text-ui-xs text-foreground-subtle">
          <span>{intl.formatMessage({ id: "settings.usage.heatmap.less" })}</span>
          <div className="flex items-center gap-1" aria-hidden="true">
            {HEATMAP_LEVEL_STYLES.map((color, level) => (
              <span
                key={level}
                className="size-2.5 rounded-[2px] border border-border/50"
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <span>{intl.formatMessage({ id: "settings.usage.heatmap.more" })}</span>
        </div>
      </div>
      {details}
    </UsageSurfaceCard>
  );
}
