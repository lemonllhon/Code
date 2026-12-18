import {
  Award,
  CalendarCheck,
  CalendarRange,
  Clock,
  Coins,
  Flame,
  KeyRound,
  RefreshCcw,
  Share2,
} from "lucide-react";
import { lazy, useState } from "react";
import { APP_USAGE_RANGES } from "@lcode/shared";
import type { AppUsageRange, AppUsageSnapshot } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useAppUsageStats } from "@/features/settings/usage-stats/hooks/useUsageStats.js";
import { UsageChartLoadBoundary } from "./UsageChartLoadBoundary.js";
import {
  UsageLifetimeSummaryCard,
  UsagePanelHeader,
  type UsageLifetimeSummaryItem,
} from "./UsageDashboardPrimitives.js";
import { UsageHeatmap } from "./UsageHeatmap.js";
import { UsageHourlyHeatmap } from "./UsageHourlyHeatmap.js";
import { CodingDailyShareDialog } from "./CodingDailyShareDialog.js";
import { UsageStatsErrorNotice } from "./UsageStatsErrorNotice.js";
import {
  USAGE_STATS_TABS_LIST_CLASS,
  USAGE_STATS_TABS_TRIGGER_CLASS,
  UsageEmptyState,
  formatSummaryCompactTokenUsage,
  formatUsageDays,
  formatUsageDuration,
} from "./UsageStatsUiParts.js";

// Recharts 会在模块初始化阶段触发 decimal.js-light 的 LN10 校验，
// 在 Electron Linux 容器里会阻断整个 renderer 启动。图表按需加载后，
// 普通启动和 e2e 首页不会被 Usage 页图表依赖影响，打开 Usage 时也由局部边界隔离。
const AppUsageDailyModelTrendChart = lazy(() =>
  import("./AppUsageDailyModelTrendChart.js").then((module) => ({
    default: module.AppUsageDailyModelTrendChart,
  })),
);
const AppUsageModelUsagePieChart = lazy(() =>
  import("./AppUsageModelUsagePieChart.js").then((module) => ({
    default: module.AppUsageModelUsagePieChart,
  })),
);

export { formatUsageDuration as formatAppUsageDuration };

export function AppUsagePanel() {
  const { intl, locale } = useLCodeIntl();
  const [range, setRange] = useState<AppUsageRange>("7d");
  const [shareOpen, setShareOpen] = useState(false);
  const {
    snapshot: lifetimeSnapshot,
    loading: lifetimeLoading,
    refresh: refreshLifetime,
  } = useAppUsageStats("all");
  const { snapshot, loading, error, refresh } = useAppUsageStats(range);
  const isRefreshing = loading || lifetimeLoading;

  // 单一渲染树保持累计热力图与时间范围分段条在 7d/30d 切换期间稳定挂载，避免焦点丢失与布局抖动。
  return (
    <div className="min-w-0 space-y-5">
      <UsagePanelHeader
        icon={<KeyRound />}
        title={intl.formatMessage({ id: "settings.usage.tab.appUsage" })}
        description={intl.formatMessage({ id: "settings.usage.apiScopeNote" })}
        actions={
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!snapshot && !lifetimeSnapshot}
              onClick={() => setShareOpen(true)}
            >
              <Share2 className="size-3.5" />
              {intl.formatMessage({ id: "settings.usage.shareCardButton" })}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRefreshing}
              onClick={() => {
                void Promise.all([refresh(), refreshLifetime()]);
              }}
            >
              <RefreshCcw className={isRefreshing ? "size-3.5 animate-spin" : "size-3.5"} />
              {intl.formatMessage({ id: "settings.usage.refresh" })}
            </Button>
          </div>
        }
      />

      <AppUsageLifetimeSummaryStrip snapshot={lifetimeSnapshot} />

      {lifetimeSnapshot?.heatmap.weeks.length ? (
        <UsageHeatmap locale={locale} intl={intl} weeks={lifetimeSnapshot.heatmap.weeks} />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-2 text-ui-base font-medium text-foreground">
          <CalendarRange className="size-4 text-foreground-subtle" aria-hidden="true" />
          <span>{intl.formatMessage({ id: "settings.usage.appUsageRangeTitle" })}</span>
        </div>
        <AppUsageRangeTabs range={range} onRangeChange={setRange} />
      </div>

      {error ? <UsageStatsErrorNotice error={error} /> : null}

      {loading && !snapshot ? (
        /* App Usage 只聚合本地 session 历史，不能复用 Coding Plan 的 monitor API 加载说明。*/
        <UsageEmptyState
          title={intl.formatMessage({ id: "settings.usage.loadingTitle" })}
          description={intl.formatMessage({
            id: "settings.usage.appUsageLoadingDescription",
          })}
        />
      ) : !snapshot ? (
        <UsageEmptyState
          title={intl.formatMessage({ id: "settings.usage.emptyTitle" })}
          description={intl.formatMessage({
            id: "settings.usage.emptyDescription",
          })}
        />
      ) : (
        <>
          <UsageChartLoadBoundary
            scope="settings.usage.app-daily-model-chart"
            resetKeys={[snapshot.range, snapshot.generatedAt]}
            loadingDescription={intl.formatMessage({
              id: "settings.usage.appUsageLoadingDescription",
            })}
          >
            <AppUsageDailyModelTrendChart snapshot={snapshot} />
          </UsageChartLoadBoundary>
          <UsageChartLoadBoundary
            scope="settings.usage.app-model-pie-chart"
            resetKeys={[snapshot.range, snapshot.generatedAt, "model-pie"]}
            loadingDescription={intl.formatMessage({
              id: "settings.usage.appUsageLoadingDescription",
            })}
          >
            <AppUsageModelUsagePieChart snapshot={snapshot} />
          </UsageChartLoadBoundary>
          <UsageHourlyHeatmap
            hourlyActivity={snapshot.hourlyActivity ?? lifetimeSnapshot?.hourlyActivity}
            models={snapshot.models}
          />
        </>
      )}
      <CodingDailyShareDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        snapshot={snapshot ?? lifetimeSnapshot}
      />
    </div>
  );
}

function AppUsageLifetimeSummaryStrip({ snapshot }: { snapshot: AppUsageSnapshot | null }) {
  const { intl, locale } = useLCodeIntl();
  const items: UsageLifetimeSummaryItem[] = [
    {
      id: "totalTokens",
      icon: <Coins />,
      label: intl.formatMessage({ id: "settings.usage.lifetimeTotalTokens" }),
      value: snapshot ? formatSummaryCompactTokenUsage(locale, snapshot.summary.totalTokens) : "--",
    },
    {
      id: "peakTokens",
      icon: <Flame />,
      label: intl.formatMessage({ id: "settings.usage.lifetimePeakTokens" }),
      value: snapshot
        ? formatSummaryCompactTokenUsage(locale, snapshot.summary.peakDayTokens)
        : "--",
    },
    {
      id: "longestSession",
      icon: <Clock />,
      label: intl.formatMessage({ id: "settings.usage.longestSession" }),
      value: snapshot ? formatUsageDuration(snapshot.summary.longestSessionMs, intl) : "--",
    },
    {
      id: "currentStreak",
      icon: <CalendarCheck />,
      label: intl.formatMessage({ id: "settings.usage.currentStreak" }),
      value: snapshot ? formatUsageDays(snapshot.summary.currentStreakDays, intl, locale) : "--",
    },
    {
      id: "longestStreak",
      icon: <Award />,
      label: intl.formatMessage({ id: "settings.usage.longestStreak" }),
      value: snapshot ? formatUsageDays(snapshot.summary.longestStreakDays, intl, locale) : "--",
    },
  ];

  return <UsageLifetimeSummaryCard items={items} />;
}

function AppUsageRangeTabs({
  range,
  onRangeChange,
}: {
  range: AppUsageRange;
  onRangeChange: (range: AppUsageRange) => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Tabs
      value={range}
      onValueChange={(value) => onRangeChange(value as AppUsageRange)}
      className="shrink-0"
    >
      <TabsList className={USAGE_STATS_TABS_LIST_CLASS}>
        {APP_USAGE_RANGES.filter((option) => option !== "all").map((option) => (
          <TabsTrigger key={option} value={option} className={USAGE_STATS_TABS_TRIGGER_CLASS}>
            {intl.formatMessage({ id: `settings.usage.range.${option}` })}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
