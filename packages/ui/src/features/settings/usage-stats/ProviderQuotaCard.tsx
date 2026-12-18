import { AlertCircle, Clock, Info, RefreshCcw } from "lucide-react";
import {
  readAntigravityAccountIssue,
  type ProviderAccount,
  type ProviderAccountQuota,
  type ProviderAccountQuotaWindow,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import { ProviderLogo } from "@/features/settings/providers/section/ProviderLogo.js";
import { computeSignInDaysRemaining } from "@/features/settings/providers/hooks/providerQuotaCredits.js";
import { sortQuotaWindowsByUrgency } from "@/features/settings/providers/hooks/quotaUrgencySort.js";
import { useProviderAccountQuota } from "@/features/settings/usage-stats/hooks/useProviderUsageStats.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import { UsageStatusBadge, type UsageStatusTone } from "./UsageDashboardPrimitives.js";

function resolveQuotaBadge(
  quota: ProviderAccountQuota | null,
  error: boolean,
): { key: string; tone: UsageStatusTone } | null {
  if (error || quota?.status === "error") {
    return {
      key: quota?.stale ? "stale" : "error",
      tone: quota?.stale ? "warning" : "destructive",
    };
  }
  if (!quota) return null;
  if (quota.status === "ready") {
    if (quota.stale) return { key: "stale", tone: "warning" };
    if (quota.partial) return { key: "partial", tone: "warning" };
    return { key: "ready", tone: "success" };
  }
  return { key: quota.status, tone: "neutral" };
}

function resolveRemainingTone(remaining: number): { text: string; bar: string } {
  if (remaining < 15) {
    return { text: "text-destructive", bar: "bg-destructive" };
  }
  if (remaining < 40) {
    return { text: "text-warning", bar: "bg-warning" };
  }
  return { text: "text-success", bar: "bg-success" };
}

export function ProviderQuotaCard({
  account,
  providerName,
  revision: _revision,
  refreshEpoch,
}: {
  account: ProviderAccount;
  providerName: string;
  revision: number;
  refreshEpoch: number;
}) {
  const { intl, locale } = useLCodeIntl();
  // 根因：其他账号签到/刷新回写 kept 会递增全局 view.revision；按本账号自身可用态隔离订阅键可阻断全表连坐重拉。
  const accountScopeKey = `${account.channelId}\0${account.enabled}\0${account.authorizationStatus === "expired" ? "expired" : "active"}`;
  const { quota, loading, error, refresh } = useProviderAccountQuota(
    account.connectionId,
    accountScopeKey,
    refreshEpoch,
  );
  const issue =
    quota?.status === "error" && readAntigravityAccountIssue(account.channelId, quota.error);
  const message = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  // 同名账号可同时属于不同供应商；额度卡必须展示两层身份，避免全部供应商视图无法区分。
  const title = `${providerName} · ${account.displayName}`;
  const statusBadge = resolveQuotaBadge(quota, error);
  const hasPlanSummary = Boolean(
    quota?.plan || quota?.balance || quota?.planExpiresAt || quota?.renewal,
  );
  const signInDaysLeft =
    account.authorizationStatus === "expired"
      ? null
      : computeSignInDaysRemaining(quota?.signInExpiresAt ?? account.signInExpiresAt);

  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-card-border bg-card"
      data-testid={`quota-${account.connectionId}`}
      aria-label={title}
    >
      <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <ProviderLogo
            channelId={account.channelId}
            fallbackName={providerName}
            className="size-5 shrink-0 rounded-sm"
          />
          <h4 className="min-w-0 truncate text-ui-base font-medium text-foreground" title={title}>
            {title}
          </h4>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {statusBadge ? (
            <UsageStatusBadge tone={statusBadge.tone}>
              {message(`quotaStatus.${statusBadge.key}`)}
            </UsageStatusBadge>
          ) : null}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={loading}
            onClick={refresh}
            aria-label={message("refreshQuota")}
          >
            <RefreshCcw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          </Button>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-3 p-4 [overflow-wrap:anywhere]">
        {loading && !quota ? (
          <p className="text-ui-sm text-foreground-subtle">{message("loading")}</p>
        ) : null}

        {error || quota?.status === "error" ? (
          <div
            role="status"
            className="flex min-w-0 items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
          >
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0">
              {issue
                ? intl.formatMessage({ id: `settings.oauth.${issue}` })
                : message("quota.error")}
            </p>
          </div>
        ) : null}

        {quota && quota.status !== "ready" && quota.status !== "error" ? (
          <div className="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-ui-sm text-foreground-subtle">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0">{message(`quota.${quota.status}`)}</p>
          </div>
        ) : null}

        {hasPlanSummary ? (
          <div className="min-w-0 space-y-1.5 rounded-lg bg-surface px-3 py-2.5">
            {quota?.plan || quota?.balance ? (
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                {quota.plan ? (
                  <p className="min-w-0 text-ui-sm font-medium text-foreground">{quota.plan}</p>
                ) : null}
                {quota.balance ? (
                  <p className="min-w-0 font-mono text-ui-sm font-semibold tabular-nums text-foreground">
                    {message("balance")}: {quota.balance}
                  </p>
                ) : null}
              </div>
            ) : null}
            {quota?.creditsPool ? (
              <p
                className="min-w-0 text-ui-xs text-foreground-subtle"
                data-testid="quota-shared-credits-pool"
              >
                {message("sharedWorkspaceCredits")}
              </p>
            ) : null}
            {quota?.planExpiresAt || quota?.renewal ? (
              <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-ui-xs text-foreground-subtle">
                {quota.planExpiresAt ? (
                  <p className="min-w-0">
                    {message("planExpiresAt")}{" "}
                    {new Date(quota.planExpiresAt).toLocaleString(locale)}
                  </p>
                ) : null}
                {quota.renewal ? (
                  <p className="min-w-0">
                    {message("renewal")}: {message(`renewal.${quota.renewal}`)}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {signInDaysLeft !== null ? (
          <div
            role="status"
            data-testid="quota-signin-expiring"
            className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-ui-xs text-warning"
          >
            <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0">
              {signInDaysLeft <= 0
                ? intl.formatMessage({ id: "settings.oauth.signInExpired" })
                : intl.formatMessage(
                    { id: "settings.oauth.signInExpiringSoon" },
                    { days: signInDaysLeft },
                  )}
            </p>
          </div>
        ) : null}

        {quota?.stale ? (
          <div className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-ui-xs text-warning">
            <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0">{message("stale")}</p>
          </div>
        ) : null}

        {quota?.partial ? (
          <div
            role="status"
            className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-ui-xs text-warning"
          >
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p className="min-w-0">{message("partial")}</p>
          </div>
        ) : null}

        {quota?.windows.length ? (
          <div className="min-w-0 space-y-2.5">
            {sortQuotaWindowsByUrgency(quota.windows).map((window) => (
              <QuotaWindow key={window.id} window={window} />
            ))}
          </div>
        ) : null}

        {quota?.status === "ready" && !quota.windows.length && !quota.balance ? (
          <p className="text-ui-sm text-foreground-subtle">{message("quota.unknown")}</p>
        ) : null}
      </div>

      {quota?.checkedAt ? (
        <p className="border-t border-border/70 bg-surface/40 px-4 py-2 text-ui-xs text-foreground-subtlest">
          {message("checkedAt")} {new Date(quota.checkedAt).toLocaleString(locale)}
        </p>
      ) : null}
    </section>
  );
}

function QuotaWindow({ window }: { window: ProviderAccountQuotaWindow }) {
  const { intl, locale } = useLCodeIntl();
  const message = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const number = (value: number) => numberFormat.format(value);
  const remaining =
    window.remainingPercent ?? (window.usedPercent === undefined ? null : 100 - window.usedPercent);
  const counts = (["used", "remaining", "limit", "carryoverAmount"] as const).flatMap((key) =>
    window[key] === undefined ? [] : [{ key, value: window[key] }],
  );
  const hasReading = window.unlimited || remaining !== null || window.display || counts.length;
  const tone = remaining !== null ? resolveRemainingTone(remaining) : null;

  return (
    <div className="min-w-0 space-y-2 rounded-lg border border-border/80 bg-surface/60 p-3 [overflow-wrap:anywhere]">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-ui-sm">
        <span className="min-w-0 font-medium text-foreground">{window.name}</span>
        {window.unlimited ? (
          <span className="rounded-md bg-success/10 px-2 py-0.5 text-ui-xs font-medium text-success">
            {message("unlimited")}
          </span>
        ) : null}
        {remaining !== null && !window.unlimited ? (
          <span className="text-ui-xs text-foreground-subtle">
            {message("remaining")}{" "}
            <span className={cn("font-mono text-ui-sm font-semibold tabular-nums", tone?.text)}>
              {number(remaining)}%
            </span>
          </span>
        ) : null}
      </div>

      {window.pool || window.modelId ? (
        <div className="flex min-w-0 flex-wrap gap-1.5">
          {window.pool ? (
            <p className="min-w-0 rounded-md border border-border/70 bg-card px-2 py-0.5 text-ui-xs text-foreground-subtle">
              {message("pool")}: {window.pool}
            </p>
          ) : null}
          {window.modelId ? (
            <p className="min-w-0 rounded-md border border-border/70 bg-card px-2 py-0.5 font-mono text-ui-xs text-foreground-subtle">
              {message("model")}: {window.modelId}
            </p>
          ) : null}
        </div>
      ) : null}

      {remaining !== null && !window.unlimited ? (
        <Progress
          value={remaining}
          className="h-2 rounded-full bg-hover"
          indicatorClassName={tone?.bar}
        />
      ) : null}

      {/* 厂商金额/说明和百分比是互补事实，不能因为存在进度条就隐藏原始可读额度。 */}
      {window.display || window.usedPercent !== undefined ? (
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          {window.display ? (
            <p className="min-w-0 text-ui-sm text-foreground">{window.display}</p>
          ) : null}
          {window.usedPercent !== undefined ? (
            <p className="min-w-0 font-mono text-ui-xs tabular-nums text-foreground-subtle">
              {message("used")} {number(window.usedPercent)}%
            </p>
          ) : null}
        </div>
      ) : null}

      {counts.length ? (
        <dl className="grid min-w-0 grid-cols-2 gap-2 text-ui-xs sm:grid-cols-3">
          {counts.map(({ key, value }) => (
            <div
              className="min-w-0 rounded-md border border-border/60 bg-card/80 px-2.5 py-1.5"
              key={key}
            >
              <dt className="text-foreground-subtle">{message(key)}</dt>
              <dd className="mt-0.5 font-mono font-medium tabular-nums text-foreground">
                {number(value)}
                {window.unit ? ` ${window.unit}` : ""}
              </dd>
            </div>
          ))}
        </dl>
      ) : window.unit ? (
        <p className="text-ui-xs text-foreground-subtle">
          {message("unit")}: {window.unit}
        </p>
      ) : null}

      {!hasReading ? (
        <p className="text-ui-sm text-foreground-subtle">{message("unknown")}</p>
      ) : null}

      {window.resetAt || window.expiresAt ? (
        <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 pt-0.5 text-ui-xs text-foreground-subtle">
          {window.resetAt ? (
            <p className="min-w-0">
              {message("resets")} {new Date(window.resetAt).toLocaleString(locale)}
            </p>
          ) : null}
          {window.expiresAt ? (
            <p className="min-w-0">
              {message("expiresAt")} {new Date(window.expiresAt).toLocaleString(locale)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
