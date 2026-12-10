import type { ProviderUsageSnapshot } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { ProviderPrivacyObservation } from "./ProviderPrivacyObservation.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

export function ProviderRequestObservationCard({
  request,
}: {
  request: ProviderUsageSnapshot["requests"][number];
}) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number | null | undefined) =>
    value == null ? m("unknown") : new Intl.NumberFormat(locale).format(value);
  return (
    <Card
      size="sm"
      className="min-w-0"
      data-testid="provider-request-observation"
      data-request-id={request.id}
    >
      <CardContent className="min-w-0 space-y-3 text-ui-caption">
        <div className="min-w-0 space-y-1">
          <p className="break-all font-medium">
            {request.providerId} · {request.modelId}
          </p>
          <time
            className="block text-ui-xs text-foreground-subtle"
            dateTime={new Date(request.startedAt).toISOString()}
          >
            {new Date(request.startedAt).toLocaleString(locale)}
          </time>
          <p className="break-all text-ui-xs text-foreground-subtle">{request.sessionId}</p>
        </div>
        <div className="space-y-1">
          <p className="break-words font-mono tabular-nums">
            {m("requestTokens")}: {n(request.contextUsedTokens)} / {n(request.contextWindowTokens)}
          </p>
          <p>
            {m("threshold")}:{" "}
            {request.contextPolicy?.enabled === false
              ? m("disabled")
              : n(request.contextPolicy?.thresholdTokens)}
          </p>
        </div>
        <div className="border-t border-border pt-2">
          <ProviderPrivacyObservation observation={request.privacy} />
        </div>
      </CardContent>
    </Card>
  );
}
