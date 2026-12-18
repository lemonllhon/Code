import { RefreshCcw } from "lucide-react";
import { isApiKeyAccess } from "@lcode/provider";
import type { ProviderApiKeyQuota } from "@lcode/shared";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { useProviderApiQuotas } from "@/features/settings/providers/hooks/useProviderApiQuotas.js";
import { sortApiKeyQuotasByUrgency } from "@/features/settings/providers/hooks/quotaUrgencySort.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { Progress } from "@/components/ui/progress.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

export function ApiProviderQuotaSection({ provider }: { provider: ProviderSettingsFormProvider }) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const isApi = isApiKeyAccess(provider.config.access);
  const revisionKey = JSON.stringify([
    provider.templateId ?? null,
    provider.config.api?.baseUrl ?? null,
    provider.apiKeySummary?.enabled ?? null,
  ]);
  const { available, snapshot, loading, error, refresh } = useProviderApiQuotas(
    provider.providerId,
    isApi,
    revisionKey,
  );
  if (!isApi || !available) {
    return <p className="text-ui-caption text-foreground-subtle">{m("noQuota")}</p>;
  }
  if (loading && !snapshot) {
    return (
      <div className="min-w-0 space-y-2" data-testid="api-provider-quota">
        <h3 className="text-ui-base font-medium">{m("quota")}</h3>
        <p className="text-ui-caption text-foreground-subtle">{m("loading")}</p>
      </div>
    );
  }
  if (snapshot && !snapshot.supported) {
    return (
      <div className="min-w-0 space-y-1.5" data-testid="api-provider-quota">
        <h3 className="text-ui-base font-medium">{m("quota")}</h3>
        <p className="break-words text-ui-caption text-foreground-subtle">
          {m("apiQuotaUnsupported")}
        </p>
      </div>
    );
  }
  const numberFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });
  const formatAmount = (value: number, currency?: string) =>
    `${numberFormat.format(value)}${currency ? ` ${currency}` : ""}`;
  return (
    <div className="min-w-0 space-y-3" data-testid="api-provider-quota">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui-base font-medium">{m("quota")}</h3>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={refresh}
          data-testid="api-quota-refresh"
        >
          <RefreshCcw
            className={loading ? "size-3.5 animate-spin" : "size-3.5"}
            aria-hidden="true"
          />
          {m("apiQuotaRefresh")}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-ui-caption text-destructive">
          {m("apiQuotaError")}
        </p>
      ) : null}
      {snapshot && snapshot.items.length === 0 ? (
        <p className="text-ui-caption text-foreground-subtle">{m("apiQuotaNoKeys")}</p>
      ) : null}
      {snapshot
        ? sortApiKeyQuotasByUrgency(snapshot.items).map((item, index) => (
            <ApiKeyQuotaCard
              key={item.keyId}
              item={item}
              index={index}
              locale={locale}
              formatAmount={formatAmount}
            />
          ))
        : null}
      {snapshot?.truncated ? (
        <p className="text-ui-xs text-foreground-subtle">
          {m("apiQuotaTruncated")} ({snapshot.items.length} / {snapshot.totalEnabledKeys})
        </p>
      ) : null}
    </div>
  );
}

function ApiKeyQuotaCard({
  item,
  index,
  locale,
  formatAmount,
}: {
  item: ProviderApiKeyQuota;
  index: number;
  locale: string;
  formatAmount: (value: number, currency?: string) => string;
}) {
  const m = useProviderManagementCopy();
  const title = item.keyLabel ?? `${m("apiQuotaKeyFallback")} #${index + 1}`;
  const remainingPercent =
    item.limit !== undefined && item.limit > 0 && item.remaining !== undefined
      ? Math.max(0, Math.min(100, (item.remaining / item.limit) * 100))
      : null;
  const currency = item.currency ?? item.unit;
  return (
    <Card size="sm" className="min-w-0" data-testid={`api-quota-${item.keyId}`}>
      <CardContent className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h4 className="min-w-0 break-words text-ui-sm font-medium">{title}</h4>
          {item.balance !== undefined ? (
            <span className="font-mono text-ui-sm tabular-nums">
              {formatAmount(item.balance, currency)}
            </span>
          ) : null}
        </div>
        {remainingPercent !== null ? <Progress value={remainingPercent} /> : null}
        {item.status === "error" ? (
          <p role="status" className="text-ui-caption text-destructive">
            {m(`apiQuotaError.${item.error ?? "request_failed"}`)}
          </p>
        ) : null}
        {item.stale ? (
          <p className="text-ui-xs text-foreground-subtle">{m("apiQuotaStale")}</p>
        ) : null}
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-ui-xs sm:grid-cols-3">
          {item.toppedUpBalance !== undefined ? (
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("apiQuotaToppedUp")}</dt>
              <dd className="font-mono tabular-nums">
                {formatAmount(item.toppedUpBalance, currency)}
              </dd>
            </div>
          ) : null}
          {item.grantedBalance !== undefined ? (
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("apiQuotaGranted")}</dt>
              <dd className="font-mono tabular-nums">
                {formatAmount(item.grantedBalance, currency)}
              </dd>
            </div>
          ) : null}
          {item.limit !== undefined ? (
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("apiQuotaLimit")}</dt>
              <dd className="font-mono tabular-nums">{formatAmount(item.limit, currency)}</dd>
            </div>
          ) : null}
          {item.used !== undefined ? (
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("apiQuotaUsed")}</dt>
              <dd className="font-mono tabular-nums">{formatAmount(item.used, currency)}</dd>
            </div>
          ) : null}
        </dl>
        {item.isFreeTier ? (
          <p className="text-ui-xs text-foreground-subtle">{m("apiQuotaFreeTier")}</p>
        ) : null}
        {item.resetAt ? (
          <p className="text-ui-xs text-foreground-subtle">
            {m("apiQuotaResetAt")} {new Date(item.resetAt).toLocaleString(locale)}
          </p>
        ) : null}
        {item.checkedAt ? (
          <p className="text-ui-xs text-foreground-subtle">
            {m("apiQuotaCheckedAt")} {new Date(item.checkedAt).toLocaleString(locale)}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
