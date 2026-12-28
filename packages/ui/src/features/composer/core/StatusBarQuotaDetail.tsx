import { RefreshCcw } from "lucide-react";
import type { ProviderAccountQuotaWindow, ProviderApiKeyQuota } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import type { ActiveProviderQuotaState } from "@/features/settings/providers/hooks/useProviderQuotaPresentation.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  formatQuotaCurrency,
  formatQuotaResetCountdown,
  readWindowRemainingPercent,
} from "@/features/settings/providers/hooks/providerQuotaSummary.js";

function OAuthWindowRow({ window }: { window: ProviderAccountQuotaWindow }) {
  const { intl, locale } = useLCodeIntl();
  const oauthMsg = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const remaining = readWindowRemainingPercent(window);
  // 不同额度池会返回同名周期，保留池名并允许长名称换行，避免截掉周期。
  const pool = window.pool?.trim();
  const label = pool && pool !== window.name ? `${pool} · ${window.name}` : window.name;
  const resetText = formatQuotaResetCountdown(window.resetAt, locale);
  const expiresIso = window.expiresAt ?? window.expiringAt;
  const formatNum = (value: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);

  return (
    <div className="min-w-0 space-y-1">
      <div className="flex items-center justify-between gap-2 text-ui-xs">
        <span
          className="min-w-0 whitespace-normal font-medium text-foreground [overflow-wrap:anywhere]"
          title={label}
        >
          {label}
        </span>
        <span className="shrink-0 font-mono tabular-nums text-foreground">
          {window.unlimited
            ? oauthMsg("unlimited")
            : remaining !== null
              ? `${Math.round(remaining)}%`
              : window.remaining !== undefined
                ? `${formatNum(window.remaining)}${window.unit ? ` ${window.unit}` : ""}`
                : (window.display ?? "—")}
        </span>
      </div>
      {remaining !== null && !window.unlimited ? <Progress value={remaining} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-ui-xs text-foreground-subtle">
        {window.remaining !== undefined && window.limit !== undefined ? (
          <span className="font-mono tabular-nums">
            {formatNum(window.remaining)} / {formatNum(window.limit)}
            {window.unit ? ` ${window.unit}` : ""}
          </span>
        ) : window.display ? (
          <span className="truncate">{window.display}</span>
        ) : (
          <span />
        )}
        {resetText ? <span>{resetText}</span> : null}
      </div>
      {expiresIso ? (
        <p className="text-ui-xs text-foreground-subtle">
          {oauthMsg("expiresAt")} {new Date(expiresIso).toLocaleDateString(locale)}
        </p>
      ) : null}
    </div>
  );
}

function ApiKeyItemRow({ item, index }: { item: ProviderApiKeyQuota; index: number }) {
  const { intl, locale } = useLCodeIntl();
  const mgmt = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.providerManagement.${key}` }, values);
  const title = item.keyLabel?.trim() || `#${index + 1}`;
  const remainingPct =
    item.limit && item.limit > 0 && item.remaining !== undefined
      ? Math.max(0, Math.min(100, (item.remaining / item.limit) * 100))
      : null;
  const primary =
    item.balance !== undefined
      ? formatQuotaCurrency(item.balance, item.currency, locale)
      : item.remaining !== undefined
        ? formatQuotaCurrency(item.remaining, item.currency, locale)
        : "—";
  const resetText = formatQuotaResetCountdown(item.resetAt, locale);

  return (
    <div
      className="token-usage-detail-group token-usage-tone space-y-1.5 rounded-lg p-2"
      data-usage-tone="quota"
    >
      <div className="flex items-center justify-between gap-2 text-ui-xs">
        <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
        <span className="shrink-0 font-mono tabular-nums text-foreground">{primary}</span>
      </div>
      {remainingPct !== null ? <Progress value={remainingPct} /> : null}
      {item.toppedUpBalance !== undefined || item.grantedBalance !== undefined ? (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-ui-xs text-foreground-subtle">
          {item.toppedUpBalance !== undefined ? (
            <span>
              {mgmt("apiQuotaToppedUp")}:{" "}
              <span className="font-mono tabular-nums text-foreground">
                {formatQuotaCurrency(item.toppedUpBalance, item.currency, locale)}
              </span>
            </span>
          ) : null}
          {item.grantedBalance !== undefined ? (
            <span>
              {mgmt("apiQuotaGranted")}:{" "}
              <span className="font-mono tabular-nums text-foreground">
                {formatQuotaCurrency(item.grantedBalance, item.currency, locale)}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
      {item.limit !== undefined && item.used !== undefined ? (
        <div className="flex flex-wrap justify-between gap-2 text-ui-xs text-foreground-subtle">
          <span className="font-mono tabular-nums">
            {mgmt("apiQuotaUsed")}: {formatQuotaCurrency(item.used, item.currency, locale)} /{" "}
            {formatQuotaCurrency(item.limit, item.currency, locale)}
          </span>
          {resetText ? <span>{resetText}</span> : null}
        </div>
      ) : resetText ? (
        <p className="text-ui-xs text-foreground-subtle">{resetText}</p>
      ) : null}
      {item.status === "error" ? (
        <p className="text-ui-xs text-destructive">
          {mgmt(`apiQuotaError.${item.error ?? "request_failed"}`)}
        </p>
      ) : null}
      {item.stale ? (
        <p className="text-ui-xs text-foreground-subtle">{mgmt("apiQuotaStale")}</p>
      ) : null}
    </div>
  );
}

export function StatusBarQuotaRefreshButton({
  loading,
  onRefresh,
}: {
  loading: boolean;
  onRefresh: () => void;
}) {
  const { intl } = useLCodeIntl();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={loading}
      data-testid="token-usage-quota-refresh"
      aria-label={intl.formatMessage({ id: "chat.tokenUsageStatusBar.quotaRefresh" })}
      onClick={(event) => {
        event.stopPropagation();
        onRefresh();
      }}
    >
      <RefreshCcw className={loading ? "size-3 animate-spin" : "size-3"} />
    </Button>
  );
}

export function StatusBarQuotaDetail({ state }: { state: ActiveProviderQuotaState }) {
  const { intl, locale } = useLCodeIntl();
  const text = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `chat.tokenUsageStatusBar.${key}` }, values);
  const oauthMsg = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  const mgmt = (key: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id: `settings.providerManagement.${key}` }, values);

  if (state.kind === "oauth") {
    return (
      <div className="max-h-72 space-y-2.5 overflow-y-auto pr-0.5">
        <div className="flex items-center justify-between gap-2 text-ui-xs text-foreground-subtle">
          <span className="min-w-0 truncate font-medium text-foreground">{state.providerName}</span>
          <span className="shrink-0">OAuth</span>
        </div>
        {state.oauthEntries.map(({ account, quota }) => (
          <div
            key={account.connectionId}
            className="token-usage-detail-group token-usage-tone space-y-2 rounded-lg p-2"
            data-usage-tone="quota"
          >
            <div className="flex items-center justify-between gap-2 text-ui-xs">
              <span className="min-w-0 truncate font-medium text-foreground">
                {account.displayName}
              </span>
              {quota.plan ? (
                <span className="shrink-0 text-foreground-subtle">{quota.plan}</span>
              ) : null}
            </div>
            {quota.windows.map((window) => (
              <OAuthWindowRow key={window.id} window={window} />
            ))}
            {quota.balance && !quota.windows.length ? (
              <p className="font-mono text-ui-xs text-foreground">{quota.balance}</p>
            ) : null}
            {quota.stale ? (
              <p className="text-ui-xs text-foreground-subtle">{oauthMsg("stale")}</p>
            ) : null}
            {quota.partial ? (
              <p className="text-ui-xs text-foreground-subtle">{oauthMsg("partial")}</p>
            ) : null}
            {quota.checkedAt ? (
              <p className="text-ui-xs text-foreground-subtle">
                {oauthMsg("checkedAt")} {new Date(quota.checkedAt).toLocaleTimeString(locale)}
              </p>
            ) : null}
          </div>
        ))}
        <p className="text-ui-xs text-foreground-subtle">{text("quotaRemainingHint")}</p>
      </div>
    );
  }

  if (state.kind === "api" && state.apiSnapshot) {
    const snap = state.apiSnapshot;
    return (
      <div className="max-h-72 space-y-2 overflow-y-auto pr-0.5">
        <div className="flex items-center justify-between gap-2 text-ui-xs text-foreground-subtle">
          <span className="min-w-0 truncate font-medium text-foreground">{state.providerName}</span>
          <span className="shrink-0">API Key</span>
        </div>
        {snap.items.map((item, index) => (
          <ApiKeyItemRow key={item.keyId} item={item} index={index} />
        ))}
        {snap.truncated ? (
          <p className="text-ui-xs text-foreground-subtle">
            {mgmt("apiQuotaTruncated", { shown: snap.items.length, total: snap.totalEnabledKeys })}
          </p>
        ) : null}
        {snap.checkedAt ? (
          <p className="text-ui-xs text-foreground-subtle">
            {mgmt("apiQuotaCheckedAt")} {new Date(snap.checkedAt).toLocaleTimeString(locale)}
          </p>
        ) : null}
      </div>
    );
  }

  return null;
}
