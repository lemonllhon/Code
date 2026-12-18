import { lazy } from "react";
import type { ProviderAccount, ProviderUsageSnapshot } from "@lcode/shared";
import { BarChart3, Cpu, Gauge, RefreshCcw, Server, Table2, Users } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { UsageChartLoadBoundary } from "./UsageChartLoadBoundary.js";
import { ProviderQuotaCard } from "./ProviderQuotaCard.js";
import { sortQuotaAccountsByUrgency } from "@/features/settings/providers/hooks/quotaUrgencySort.js";
import { ProviderTokenActivity } from "./ProviderTokenActivity.js";
import { ProviderUsageOverview } from "./ProviderUsageOverview.js";
import {
  ProviderUsageGroups,
  ProviderUsageRequests,
  ProviderUsageSummary,
} from "./ProviderUsageDetails.js";
import {
  USAGE_VIEW_TABS_LIST_CLASS,
  USAGE_VIEW_TABS_TRIGGER_CLASS,
  UsageEmptyState,
} from "./UsageStatsUiParts.js";

const ProviderUsageChart = lazy(() =>
  import("./ProviderUsageChart.js").then((module) => ({ default: module.ProviderUsageChart })),
);
const ProviderModelUsageChart = lazy(() =>
  import("./ProviderModelUsageChart.js").then((module) => ({
    default: module.ProviderModelUsageChart,
  })),
);
const views = ["charts", "statistics", "requests-quotas"] as const;
export type ProviderUsageView = (typeof views)[number];

const VIEW_ICONS = {
  charts: BarChart3,
  statistics: Table2,
  "requests-quotas": Gauge,
} as const;

export function ProviderUsageViews({
  activeView,
  onViewChange,
  snapshot,
  lifetime,
  overviewUnavailable,
  chartResetKey,
  providerLabel,
  accountLabel,
  onPage,
  quotaAccounts,
  accountsLoading,
  accountsError,
  accountRevision,
  quotaRefreshEpoch,
  onRefreshQuotas,
}: {
  activeView: ProviderUsageView;
  onViewChange: (view: ProviderUsageView) => void;
  snapshot: ProviderUsageSnapshot | null;
  lifetime: ProviderUsageSnapshot | null;
  overviewUnavailable: boolean;
  chartResetKey: string;
  providerLabel: (id: string) => string;
  accountLabel: (id: string | null) => string;
  onPage: (offset: number) => void;
  quotaAccounts: ProviderAccount[];
  accountsLoading: boolean;
  accountsError: boolean;
  accountRevision: number;
  quotaRefreshEpoch: number;
  onRefreshQuotas: () => void;
}) {
  const { intl } = useLCodeIntl();
  const m = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const unavailable = overviewUnavailable ? (
    <p
      role="status"
      className="rounded-xl border border-warning/25 bg-warning/10 px-4 py-2.5 text-ui-sm text-warning"
    >
      {m("overviewUnavailable")}
    </p>
  ) : null;
  return (
    <Tabs
      value={activeView}
      onValueChange={(value) => onViewChange(value as ProviderUsageView)}
      className="min-w-0 gap-5"
    >
      <TabsList aria-label={m("views")} className={USAGE_VIEW_TABS_LIST_CLASS}>
        {views.map((view) => {
          const Icon = VIEW_ICONS[view];
          return (
            <TabsTrigger key={view} value={view} className={USAGE_VIEW_TABS_TRIGGER_CLASS}>
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{m(`view.${view}`)}</span>
            </TabsTrigger>
          );
        })}
      </TabsList>

      <TabsContent value="charts" className="min-w-0 space-y-5">
        {lifetime ? <ProviderTokenActivity snapshot={lifetime} /> : null}
        {unavailable}
        {snapshot &&
          (!snapshot.summary.requestCount ? (
            <UsageEmptyState title={m("empty")} description={m("retention")} />
          ) : (
            <>
              <UsageChartLoadBoundary
                scope="oauth-usage"
                resetKeys={[snapshot.generatedAt, chartResetKey]}
                loadingDescription={m("loading")}
              >
                <ProviderUsageChart snapshot={snapshot} />
              </UsageChartLoadBoundary>
              <UsageChartLoadBoundary
                scope="oauth-model-usage"
                resetKeys={[snapshot.generatedAt, chartResetKey]}
                loadingDescription={m("loading")}
              >
                <ProviderModelUsageChart snapshot={snapshot} providerLabel={providerLabel} />
              </UsageChartLoadBoundary>
            </>
          ))}
      </TabsContent>

      <TabsContent value="statistics" className="min-w-0 space-y-5">
        <ProviderUsageOverview snapshot={lifetime} />
        {unavailable}
        {snapshot ? (
          <>
            <ProviderUsageSummary summary={snapshot.summary} />
            {/* 原因：三表并排挤压长账号名称及数值列；独占整行才能在大字号下完整展示。 */}
            <div className="min-w-0 space-y-4">
              <ProviderUsageGroups
                title={m("providers")}
                icon={<Server />}
                groups={snapshot.providers}
                label={(group) => providerLabel(group.providerId)}
              />
              <ProviderUsageGroups
                title={m("accounts")}
                icon={<Users />}
                groups={snapshot.accounts}
                label={(group) =>
                  `${providerLabel(group.providerId)} · ${accountLabel(group.accountConnectionId)}`
                }
              />
              <ProviderUsageGroups
                title={m("models")}
                icon={<Cpu />}
                groups={snapshot.models}
                label={(group) =>
                  `${providerLabel(group.providerId)} · ${group.modelId ?? m("unknown")}`
                }
              />
            </div>
          </>
        ) : null}
      </TabsContent>

      {/* 原因：卸载额度卡会重新读取并丢失刷新中的状态；隐藏展示，保留原 hook 的唯一读取路径。 */}
      <TabsContent
        value="requests-quotas"
        forceMount
        className={`min-w-0 space-y-5${activeView === "requests-quotas" ? "" : " hidden"}`}
      >
        {/* 实时额度前置，避免 25 行请求记录将最常查看的账号额度压在页面底部。 */}
        <section className="min-w-0 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-card-border bg-card px-4 py-3">
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <Gauge className="mt-0.5 size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="text-ui-base font-medium text-foreground">{m("quotaTitle")}</h3>
                <p className="mt-0.5 text-ui-sm text-foreground-subtle">{m("quotaSource")}</p>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={!quotaAccounts.length}
              data-testid="refresh-visible-quotas"
              onClick={onRefreshQuotas}
            >
              <RefreshCcw className="size-3.5" />
              {m("refreshQuotas")}
            </Button>
          </div>
          {accountsLoading ? (
            <p className="text-ui-sm text-foreground-subtle">{m("loading")}</p>
          ) : null}
          {accountsError ? (
            <p
              role="status"
              className="rounded-xl border border-destructive/25 bg-destructive/10 px-4 py-2.5 text-ui-sm text-destructive"
            >
              {m("accountsUnavailable")}
            </p>
          ) : null}
          {!accountsLoading && !quotaAccounts.length ? (
            <p className="rounded-xl border border-dashed border-border bg-card px-4 py-6 text-center text-ui-sm text-foreground-subtle">
              {m("noQuotaAccounts")}
            </p>
          ) : null}
          {quotaAccounts.length ? (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {sortQuotaAccountsByUrgency(quotaAccounts).map((account) => (
                <ProviderQuotaCard
                  key={account.connectionId}
                  account={account}
                  providerName={providerLabel(`oauth:${account.channelId}`)}
                  revision={accountRevision}
                  refreshEpoch={quotaRefreshEpoch}
                />
              ))}
            </div>
          ) : null}
        </section>

        {snapshot ? (
          <ProviderUsageRequests
            snapshot={snapshot}
            providerLabel={providerLabel}
            accountLabel={accountLabel}
            onPage={onPage}
          />
        ) : null}
      </TabsContent>
    </Tabs>
  );
}
