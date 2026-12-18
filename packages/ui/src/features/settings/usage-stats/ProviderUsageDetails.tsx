import type { ReactNode } from "react";
import { Activity, Coins, Gauge, Info } from "lucide-react";
import type { ProviderUsageGroup, ProviderUsageMetrics } from "@lcode/shared";
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableContainer,
  DataTableHead,
  DataTableHeader,
  DataTableRow,
} from "@/components/controls/DataTable.js";
import { ProviderLogo } from "@/features/settings/providers/section/ProviderLogo.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { UsageSurfaceCard } from "./UsageDashboardPrimitives.js";
import { ProviderUsageRequests, resolveProviderChannelId } from "./ProviderUsageRequests.js";
import { formatCompactNumber } from "./UsageStatsUiParts.js";

export { ProviderUsageRequests };

interface SummaryMetricItem {
  key: string;
  value: string;
  valueClassName?: string;
}

export function ProviderUsageSummary({ summary }: { summary: ProviderUsageMetrics }) {
  const { intl, locale } = useLCodeIntl();
  const m = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);

  // 部分供应商写入字段长期为零或缺失；按用户要求取消该指标，读取和总量沿用原口径。
  // 13 项按「请求概览(4) + 延迟与效率(4) + Token 构成(5)」三组均分，消除 4 列网格下的孤立尾卡。
  const requestMetrics: SummaryMetricItem[] = [
    { key: "requests", value: n(summary.requestCount) },
    {
      key: "success",
      value: n(summary.successCount),
      valueClassName: summary.successCount > 0 ? "text-success" : undefined,
    },
    {
      key: "errors",
      value: n(summary.errorCount),
      valueClassName: summary.errorCount > 0 ? "text-destructive" : undefined,
    },
    {
      key: "cancelled",
      value: n(summary.cancelledCount),
      valueClassName: summary.cancelledCount > 0 ? "text-warning" : "text-foreground-subtle",
    },
  ];

  const tokenMetrics: SummaryMetricItem[] = [
    { key: "tokens", value: n(summary.totalTokens), valueClassName: "font-semibold" },
    { key: "input", value: n(summary.inputTokens) },
    { key: "output", value: n(summary.outputTokens) },
    { key: "cacheRead", value: n(summary.cacheReadTokens) },
    { key: "reasoning", value: n(summary.reasoningTokens) },
  ];

  const performanceMetrics: SummaryMetricItem[] = [
    {
      key: "ttft",
      value:
        summary.avgTimeToFirstTokenMs === null
          ? m("unknown")
          : `${n(Math.round(summary.avgTimeToFirstTokenMs))} ms`,
    },
    {
      key: "duration",
      value:
        summary.avgDurationMs === null
          ? m("unknown")
          : `${n(Math.round(summary.avgDurationMs))} ms`,
    },
    {
      key: "cacheRate",
      value:
        summary.cacheHitRate === null
          ? m("unknown")
          : new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(
              summary.cacheHitRate,
            ),
    },
    { key: "retries", value: n(summary.retryCount) },
  ];

  return (
    <section
      data-testid="oauth-usage-summary"
      aria-label={m("summary")}
      className="min-w-0 space-y-3.5"
    >
      <div className="grid min-w-0 gap-3.5 lg:grid-cols-2">
        <SummaryGroupCard
          icon={<Activity />}
          title={m("summaryGroup.requests")}
          items={requestMetrics}
          m={m}
          gridClassName="grid-cols-2 sm:grid-cols-4"
        />
        <SummaryGroupCard
          icon={<Gauge />}
          title={m("summaryGroup.performance")}
          items={performanceMetrics}
          m={m}
          gridClassName="grid-cols-2 sm:grid-cols-4"
        />
      </div>
      <SummaryGroupCard
        icon={<Coins />}
        title={m("summaryGroup.tokens")}
        items={tokenMetrics}
        m={m}
        gridClassName="grid-cols-2 lg:grid-cols-5"
        spanFirstOnCompact
      />
      <p className="flex items-start gap-1.5 px-1 text-ui-xs text-foreground-subtle">
        <Info className="mt-0.5 size-3.5 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        <span className="min-w-0">
          {intl.formatMessage(
            { id: "settings.oauthUsage.coverage" },
            { known: n(summary.knownUsageRequests), total: n(summary.requestCount) },
          )}
        </span>
      </p>
    </section>
  );
}

function SummaryGroupCard({
  icon,
  title,
  items,
  m,
  gridClassName,
  spanFirstOnCompact = false,
}: {
  icon: ReactNode;
  title: string;
  items: readonly SummaryMetricItem[];
  m: (key: string) => string;
  gridClassName: string;
  spanFirstOnCompact?: boolean;
}) {
  return (
    <UsageSurfaceCard icon={icon} title={title} contentClassName="p-0">
      <dl className={cn("grid gap-px bg-border/70", gridClassName)}>
        {items.map((item, index) => (
          <div
            key={item.key}
            className={cn(
              "min-w-0 bg-card px-3.5 py-3",
              spanFirstOnCompact && index === 0 && "col-span-2 lg:col-span-1",
            )}
          >
            {/* 保留 dt 纯文本与同父 dd 兄弟结构，保证无障碍语义与统计回归测试一致。 */}
            <dt className="text-ui-xs text-foreground-subtle">{m(item.key)}</dt>
            <dd
              className={cn(
                "mt-1 break-words font-mono text-ui-lg font-medium tabular-nums text-foreground",
                item.valueClassName,
              )}
            >
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
    </UsageSurfaceCard>
  );
}

export function ProviderUsageGroups({
  title,
  icon,
  groups,
  label,
}: {
  title: string;
  icon?: ReactNode;
  groups: ProviderUsageGroup[];
  label: (group: ProviderUsageGroup) => string;
}) {
  const { intl, locale } = useLCodeIntl();
  const m = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const showTtft = groups.some((group) => group.ttftP50Ms != null || group.ttftP90Ms != null);
  return (
    <UsageSurfaceCard
      ariaLabel={title}
      icon={icon}
      title={title}
      badge={
        <span className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-ui-xs tabular-nums text-foreground-subtle">
          {groups.length}
        </span>
      }
      contentClassName="p-0"
    >
      {groups.length ? (
        <DataTableContainer className="rounded-none border-0 bg-transparent">
          <DataTable className="min-w-md">
            <DataTableHeader>
              <DataTableRow className="hover:bg-transparent">
                <DataTableHead className="px-4 py-2.5 text-ui-xs font-medium">
                  {m("name")}
                </DataTableHead>
                <DataTableHead className="px-3 py-2.5 text-right text-ui-xs font-medium">
                  {m("requests")}
                </DataTableHead>
                <DataTableHead className="px-3 py-2.5 text-right text-ui-xs font-medium">
                  {m("tokens")}
                </DataTableHead>
                {showTtft ? (
                  <DataTableHead className="px-3 py-2.5 text-right text-ui-xs font-medium">
                    TTFT P50 / P90
                  </DataTableHead>
                ) : null}
                <DataTableHead className="px-4 py-2.5 text-right text-ui-xs font-medium">
                  {m("errors")}
                </DataTableHead>
              </DataTableRow>
            </DataTableHeader>
            <DataTableBody>
              {groups.map((group) => {
                const channelId = resolveProviderChannelId(group.providerId, group.authChannelId);
                return (
                  <DataTableRow
                    key={[group.providerId, group.accountConnectionId, group.modelId].join(":")}
                  >
                    {/* 长邮箱可在任意位置换行，避免表格的最小内容宽度撑破窄屏。 */}
                    <DataTableCell className="w-full wrap-anywhere px-4 py-2.5">
                      <div className="flex min-w-0 items-start gap-2">
                        {channelId ? (
                          <ProviderLogo
                            channelId={channelId}
                            className="mt-0.5 size-4 shrink-0 rounded-sm"
                          />
                        ) : null}
                        <span className="min-w-0 wrap-anywhere">{label(group)}</span>
                      </div>
                    </DataTableCell>
                    <DataTableCell className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums">
                      {group.requestCount}
                    </DataTableCell>
                    <DataTableCell className="whitespace-nowrap px-3 py-2.5 text-right font-mono tabular-nums">
                      {group.knownUsageRequests
                        ? formatCompactNumber(locale, group.totalTokens)
                        : m("unknown")}
                    </DataTableCell>
                    {showTtft ? (
                      <DataTableCell className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-ui-xs tabular-nums text-foreground-subtle">
                        {group.ttftP50Ms != null ? `${Math.round(group.ttftP50Ms)}ms` : "--"}
                        {" / "}
                        {group.ttftP90Ms != null ? `${Math.round(group.ttftP90Ms)}ms` : "--"}
                      </DataTableCell>
                    ) : null}
                    <DataTableCell
                      className={cn(
                        "whitespace-nowrap px-4 py-2.5 text-right font-mono tabular-nums",
                        group.errorCount > 0
                          ? "font-medium text-destructive"
                          : "text-foreground-subtle",
                      )}
                    >
                      {group.errorCount}
                    </DataTableCell>
                  </DataTableRow>
                );
              })}
            </DataTableBody>
          </DataTable>
        </DataTableContainer>
      ) : (
        <p className="px-4 py-6 text-center text-ui-sm text-foreground-subtle">{m("empty")}</p>
      )}
    </UsageSurfaceCard>
  );
}
