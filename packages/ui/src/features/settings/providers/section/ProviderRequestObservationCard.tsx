import type { ProviderUsageSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { ProviderPrivacyObservation } from "./ProviderPrivacyObservation.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import { cn } from "@/shared/lib/utils.js";

export function ProviderRequestObservationCard({
  request,
  providerDisplayName,
}: {
  request: ProviderUsageSnapshot["requests"][number];
  providerDisplayName?: string;
}) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number | null | undefined) =>
    value == null ? m("unknown") : new Intl.NumberFormat(locale).format(value);
  const used = request.contextUsedTokens;
  const capacity = request.contextWindowTokens;
  const ratio =
    used != null && capacity != null && capacity > 0
      ? Math.min(100, (used / capacity) * 100)
      : null;
  const barTone =
    ratio == null
      ? "bg-brand"
      : ratio >= 85
        ? "bg-destructive"
        : ratio >= 65
          ? "bg-warning"
          : "bg-brand";
  const badgeTone =
    ratio == null ? "neutral" : ratio >= 85 ? "destructive" : ratio >= 65 ? "warning" : "brand";
  const providerTitle = providerDisplayName?.trim();
  const hasDistinctTitle = Boolean(providerTitle && providerTitle !== request.providerId);
  const providerModelLabel = `${request.providerId} · ${request.modelId}`;
  return (
    <article
      className="min-w-0 overflow-hidden rounded-xl border border-border/85 bg-card"
      data-testid="provider-request-observation"
      data-request-id={request.id}
    >
      <div className="space-y-3 p-3.5 text-ui-sm">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p
              className="min-w-0 truncate font-medium text-foreground"
              title={hasDistinctTitle ? providerTitle : providerModelLabel}
            >
              {hasDistinctTitle ? providerTitle : providerModelLabel}
            </p>
            <time
              className="shrink-0 font-mono text-ui-xs tabular-nums text-foreground-subtle"
              dateTime={new Date(request.startedAt).toISOString()}
            >
              {new Date(request.startedAt).toLocaleString(locale)}
            </time>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
            {hasDistinctTitle ? (
              <span
                className="max-w-full truncate rounded-md border border-border/70 bg-surface/50 px-1.5 py-0.5 font-mono text-ui-xs text-foreground"
                title={providerModelLabel}
              >
                {providerModelLabel}
              </span>
            ) : null}
            <span
              className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtlest"
              title={request.sessionId}
            >
              {request.sessionId}
            </span>
          </div>
        </div>
        <div className="space-y-2 rounded-lg border border-border/70 bg-surface/25 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-ui-xs">
            <span className="text-foreground-subtle">{m("requestTokens")}</span>
            <div className="flex items-center gap-2">
              <span className="break-words font-mono font-medium tabular-nums text-foreground">
                {n(used)} / {n(capacity)}
              </span>
              {ratio != null ? (
                <SettingsStatusBadge tone={badgeTone} shape="pill" className="tabular-nums">
                  {Math.round(ratio)}%
                </SettingsStatusBadge>
              ) : null}
            </div>
          </div>
          {ratio != null ? (
            <div
              aria-hidden="true"
              className="h-1.5 w-full overflow-hidden rounded-full bg-surface"
            >
              <div
                className={cn("h-full rounded-full transition-[width]", barTone)}
                style={{ width: `${Math.max(2, ratio)}%` }}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 text-ui-xs">
            <span className="text-foreground-subtle">{m("threshold")}</span>
            <span className="font-mono tabular-nums text-foreground-subtle">
              {request.contextPolicy?.enabled === false
                ? m("disabled")
                : n(request.contextPolicy?.thresholdTokens)}
            </span>
          </div>
        </div>
      </div>
      <div className="border-t border-border/70 bg-surface/20 px-3.5 py-2.5">
        <ProviderPrivacyObservation observation={request.privacy} />
      </div>
    </article>
  );
}
