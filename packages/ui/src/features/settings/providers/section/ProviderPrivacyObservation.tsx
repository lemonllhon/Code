import type { ExecutionPolicyObservation } from "@lcode/shared";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

/** 仅展示原账本的安全计数；缺失观察不能推断为未开启或零命中。 */
export function ProviderPrivacyObservation({
  observation,
}: {
  observation?: ExecutionPolicyObservation;
}) {
  const m = useProviderManagementCopy();
  const { intl, locale } = useLCodeIntl();
  const number = new Intl.NumberFormat(locale);
  const signed = new Intl.NumberFormat(locale, { signDisplay: "always" });
  if (!observation)
    return (
      <p className="inline-flex items-center gap-1.5 text-ui-xs text-foreground-subtle">
        <ShieldOff className="size-3.5 shrink-0 text-foreground-subtlest" aria-hidden="true" />
        <span>{m("privacyUnobserved")}</span>
      </p>
    );
  const delta = observation.sentBytes - observation.inputBytes;
  const applied = observation.maskedPlaces > 0 || (observation.redactedImages ?? 0) > 0;
  const kindEntries = Object.entries(observation.kindCounts ?? {}).sort((a, b) => b[1] - a[1]);
  const formatKind = (kind: string) => {
    const id = `settings.providerManagement.kind.${kind}`;
    const formatted = intl.formatMessage({ id });
    return formatted === id ? kind : formatted;
  };
  return (
    <div className="min-w-0 space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <SettingsStatusBadge tone={applied ? "brand" : "neutral"} shape="pill">
          <ShieldCheck className="size-3" aria-hidden="true" />
          {m(applied ? "privacyApplied" : "privacyNoMatches")}
        </SettingsStatusBadge>
      </div>
      {kindEntries.length ? (
        <div className="space-y-1" data-testid="privacy-kind-audit">
          <p className="text-ui-xs text-foreground-subtle">{m("kindBreakdown")}</p>
          <div className="flex flex-wrap gap-1.5">
            {kindEntries.map(([kind, count]) => (
              <SettingsStatusBadge
                key={kind}
                tone="neutral"
                shape="pill"
                className="font-mono tabular-nums"
              >
                {formatKind(kind)} ×{number.format(count)}
              </SettingsStatusBadge>
            ))}
          </div>
        </div>
      ) : null}
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 text-ui-xs">
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("maskedValues")}</dt>
          <dd className="break-words font-mono font-medium tabular-nums text-foreground">
            {number.format(observation.maskedValues)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("masked")}</dt>
          <dd className="break-words font-mono font-medium tabular-nums text-foreground">
            {number.format(observation.maskedPlaces)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("maskingMs")}</dt>
          <dd className="break-words font-mono tabular-nums text-foreground">
            {number.format(Math.round(observation.maskingMs))} ms
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("byteChange")}</dt>
          <dd className="break-words font-mono tabular-nums text-foreground">
            {signed.format(delta)} B
          </dd>
        </div>
        <div className="col-span-2 min-w-0">
          <dt className="text-foreground-subtle">{m("bytes")}</dt>
          <dd className="break-words font-mono tabular-nums text-foreground">
            {number.format(observation.inputBytes)} → {number.format(observation.sentBytes)} B
          </dd>
        </div>
        {observation.redactedImages || observation.unreadImages || observation.ocrEngine ? (
          <>
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("redactedImages")}</dt>
              <dd className="break-words font-mono font-medium tabular-nums text-foreground">
                {number.format(observation.redactedImages ?? 0)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-foreground-subtle">{m("unreadImages")}</dt>
              <dd className="break-words font-mono font-medium tabular-nums text-foreground">
                {number.format(observation.unreadImages ?? 0)}
              </dd>
            </div>
            {observation.ocrEngine ? (
              <div className="col-span-2 min-w-0">
                <dt className="text-foreground-subtle">{m("ocrEngine")}</dt>
                <dd className="break-words font-mono text-foreground">{observation.ocrEngine}</dd>
              </div>
            ) : null}
          </>
        ) : null}
      </dl>
    </div>
  );
}
