import { useState } from "react";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableHead,
  DataTableHeader,
  DataTableRow,
} from "@/components/controls/DataTable.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import type { HeatmapDisplayColumn, TokenActivityMode } from "./UsageHeatmapCells.js";
import { type HeatmapMonthLabel, UsageTokenActivityCard } from "./UsageTokenActivityCard.js";
import { formatCompactNumber, formatFullDay, formatMonth } from "./UsageStatsUiParts.js";

const WEEK_DAYS = 7;
const MAX_WEEKS = 54;
const DISPLAY_WEEKS = 52;
const DAY_MS = 86_400_000;
type Day = ProviderUsageSnapshot["daily"][number];
type Value = { tokens: number; requests: number; known: number };

const value = (days: readonly Day[]): Value =>
  days.reduce(
    (sum, day) => ({
      tokens: sum.tokens + day.totalTokens,
      requests: sum.requests + day.requestCount,
      known: sum.known + day.knownUsageRequests,
    }),
    { tokens: 0, requests: 0, known: 0 },
  );

const dayIndex = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

export function ProviderTokenActivity({ snapshot }: { snapshot: ProviderUsageSnapshot }) {
  const { intl, locale } = useLCodeIntl();
  const [mode, setMode] = useState<TokenActivityMode>("daily");
  const { daily } = snapshot;
  const first = daily[0];
  if (!first) return null;

  const firstIndex = dayIndex(first.date);
  const firstWeek = firstIndex - new Date(firstIndex * DAY_MS).getUTCDay();
  const lastIndex = dayIndex(daily.at(-1)!.date);
  const count = Math.min(MAX_WEEKS, Math.ceil((lastIndex - firstWeek + 1) / WEEK_DAYS));
  const weeks = Array.from({ length: count }, (_, week) =>
    daily.filter((day) => Math.floor((dayIndex(day.date) - firstWeek) / WEEK_DAYS) === week),
  );
  const byDate = new Map(daily.map((day) => [day.date, day]));
  const sums = weeks.map((week, i) =>
    value(mode === "cumulative" ? weeks.slice(0, i + 1).flat() : week),
  );
  const max =
    mode === "daily"
      ? Math.max(...daily.map((day) => day.totalTokens))
      : Math.max(...sums.map((sum) => sum.tokens));
  const tokens = (entry: Value) =>
    entry.requests && !entry.known
      ? intl.formatMessage({ id: "settings.oauthUsage.unknown" })
      : formatCompactNumber(locale, entry.tokens);
  const title = (date: string, entry: Value) =>
    intl.formatMessage(
      { id: `settings.oauthUsage.activity.${mode}` },
      {
        date: formatFullDay(locale, date),
        tokens: tokens(entry),
        requests: entry.requests,
        known: entry.known,
      },
    );
  const level = (entry: Value) =>
    Math.min(
      4,
      entry.tokens > 0 && max > 0 ? Math.max(1, Math.ceil((entry.tokens / max) * 4)) : 0,
    ) as 0 | 1 | 2 | 3 | 4;

  const columns: HeatmapDisplayColumn[] = weeks.map((week, i) => ({
    key: String(i),
    monthDate: week[0]?.date ?? first.date,
    tooltipTitle: mode === "daily" ? null : title(week.at(-1)?.date ?? first.date, sums[i]!),
    cells: Array.from({ length: WEEK_DAYS }, (_, day) => {
      const date = new Date((firstWeek + i * WEEK_DAYS + day) * DAY_MS).toISOString().slice(0, 10);
      const observed = byDate.get(date);
      const sum = mode === "daily" ? value(observed ? [observed] : []) : sums[i]!;
      return {
        key: date,
        tooltipTitle: observed && mode === "daily" ? title(date, sum) : undefined,
        level: mode === "daily" || observed ? level(sum) : 0,
        hasUsage: !!observed && sum.requests > 0,
        columnHover: mode !== "daily",
      };
    }),
  }));

  // 与 API 保持紧凑周网格；保留区之外只是无日期/无提示的空位，不能冒充零消耗记录。
  const displayColumns: HeatmapDisplayColumn[] = [
    ...Array.from({ length: Math.max(0, DISPLAY_WEEKS - columns.length) }, (_, week) => ({
      key: `empty-${week}`,
      monthDate: "",
      tooltipTitle: null,
      cells: Array.from({ length: WEEK_DAYS }, (_, day) => ({
        key: `empty-${week}-${day}`,
        level: 0 as const,
        hasUsage: false,
        columnHover: false,
      })),
    })),
    ...columns,
  ];

  const months: HeatmapMonthLabel[] = [];
  for (const column of displayColumns) {
    const monthKey = column.monthDate ? column.monthDate.slice(0, 7) : "__empty__";
    const last = months.at(-1);
    if (last && last.key === monthKey) {
      last.span++;
    } else {
      months.push({
        key: monthKey === "__empty__" ? `empty-${months.length}` : monthKey,
        label: column.monthDate ? formatMonth(locale, column.monthDate) : "",
        span: 1,
      });
    }
  }

  return (
    <UsageTokenActivityCard
      cardTestId="oauth-token-activity"
      gridTestId={`oauth-activity-${mode}`}
      mode={mode}
      onModeChange={setMode}
      columns={displayColumns}
      months={months}
      details={
        <Disclosure label={intl.formatMessage({ id: "settings.oauthUsage.activityDetails" })}>
          <div
            role="region"
            aria-label={intl.formatMessage({ id: "settings.oauthUsage.activityDetails" })}
            tabIndex={0}
            className="mt-2 max-h-52 overflow-auto rounded-lg border border-border/70 bg-background text-ui-sm"
          >
            <DataTable>
              <DataTableHeader>
                <DataTableRow className="hover:bg-transparent">
                  {["time", "tokens", "requests", "coverageTitle"].map((key, index) => (
                    <DataTableHead key={key} className={index === 0 ? "text-left" : "text-right"}>
                      {intl.formatMessage({ id: `settings.oauthUsage.${key}` })}
                    </DataTableHead>
                  ))}
                </DataTableRow>
              </DataTableHeader>
              <DataTableBody>
                {daily.map((day) => (
                  <DataTableRow key={day.date}>
                    <DataTableCell className="whitespace-nowrap">
                      {formatFullDay(locale, day.date)}
                    </DataTableCell>
                    <DataTableCell className="text-right font-mono tabular-nums">
                      {tokens(value([day]))}
                    </DataTableCell>
                    <DataTableCell className="text-right font-mono tabular-nums">
                      {day.requestCount}
                    </DataTableCell>
                    <DataTableCell className="text-right font-mono tabular-nums">
                      {day.knownUsageRequests} / {day.requestCount}
                    </DataTableCell>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          </div>
        </Disclosure>
      }
      footer={
        <div className="space-y-1">
          <p>{intl.formatMessage({ id: "settings.oauthUsage.activityScope" })}</p>
          {snapshot.activity?.dailyTruncated ? (
            <p>{intl.formatMessage({ id: "settings.oauthUsage.activityTruncated" })}</p>
          ) : null}
        </div>
      }
    />
  );
}
