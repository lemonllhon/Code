import { RefreshCcw } from "lucide-react";
import type { RoutingStrategy } from "@lcode/shared";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { useProviderRoutingDiagnostics } from "@/features/settings/providers/hooks/useProviderRoutingDiagnostics.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

const KNOWN_FALLBACK_REASONS = new Set([
  "signals-unknown",
  "expiry-unverifiable",
  "quota-unknown",
  "quota-incomparable",
]);

export function ProviderRoutingDiagnosticsCard({
  provider,
}: {
  provider: ProviderSettingsFormProvider;
}) {
  const m = useProviderManagementCopy();
  const { intl, locale } = useLCodeIntl();
  const channelId =
    provider.config.access?.type === "oauth-account" ? provider.config.access.channelId : null;
  const configuredStrategy: RoutingStrategy = provider.config.routing?.strategy ?? "reliable-first";
  const { available, summary, loading, error, refresh } = useProviderRoutingDiagnostics(channelId);
  const strategyLabel = (strategy: RoutingStrategy) =>
    intl.formatMessage({ id: `settings.routing.${strategy}` });
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  const fallbackLabel = (reason?: string) => {
    if (!reason) return null;
    return KNOWN_FALLBACK_REASONS.has(reason) ? m(`routingFallback.${reason}`) : reason;
  };
  return (
    <Card size="sm" className="min-w-0" data-testid="provider-routing-diagnostics">
      <CardContent className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui-base font-medium">{m("routingDiagnostics")}</h3>
          {channelId && available ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={loading}
              onClick={refresh}
              aria-label={m("routingDiagnosticsRefresh")}
              data-testid="routing-diagnostics-refresh"
            >
              <RefreshCcw
                className={loading ? "size-3.5 animate-spin" : "size-3.5"}
                aria-hidden="true"
              />
            </Button>
          ) : null}
        </div>
        {channelId && available ? (
          error ? (
            <p role="alert" className="text-ui-caption text-destructive">
              {m("routingDiagnosticsError")}
            </p>
          ) : summary ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-ui-caption">
              <div className="min-w-0">
                <dt className="text-foreground-subtle">{m("routingConfigured")}</dt>
                <dd className="break-words font-medium">
                  {strategyLabel(summary.requestedStrategy)}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-foreground-subtle">{m("routingEffective")}</dt>
                <dd className="break-words font-medium">
                  {strategyLabel(summary.effectiveStrategy)}
                </dd>
              </div>
              {summary.fallbackReason ? (
                <div className="col-span-2 min-w-0">
                  <dt className="text-foreground-subtle">{m("routingFallbackReason")}</dt>
                  <dd className="break-words">{fallbackLabel(summary.fallbackReason)}</dd>
                </div>
              ) : null}
              <div className="min-w-0">
                <dt className="text-foreground-subtle">{m("routingInFlight")}</dt>
                <dd className="font-mono tabular-nums">{n(summary.activeReservations)}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-foreground-subtle">{m("routingCooling")}</dt>
                <dd className="font-mono tabular-nums">
                  {n(summary.coolingCount)} / {n(summary.blockedCount)}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-ui-caption text-foreground-subtle">{m("loading")}</p>
          )
        ) : (
          <div className="min-w-0 space-y-1 text-ui-caption">
            <p className="break-words">
              <span className="text-foreground-subtle">{m("routingConfigured")}: </span>
              <span className="font-medium">{strategyLabel(configuredStrategy)}</span>
            </p>
            <p className="break-words text-foreground-subtle">{m("routingDiagnosticsApiNote")}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
