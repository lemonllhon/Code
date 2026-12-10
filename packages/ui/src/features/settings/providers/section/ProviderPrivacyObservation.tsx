import type { ExecutionPolicyObservation } from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

/** 仅展示原账本的安全计数；缺失观察不能推断为未开启或零命中。 */
export function ProviderPrivacyObservation({
  observation,
}: {
  observation?: ExecutionPolicyObservation;
}) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const number = new Intl.NumberFormat(locale);
  const signed = new Intl.NumberFormat(locale, { signDisplay: "always" });
  if (!observation)
    return <p className="text-ui-caption text-foreground-subtle">{m("privacyUnobserved")}</p>;
  const delta = observation.sentBytes - observation.inputBytes;
  return (
    <div className="min-w-0 space-y-2">
      <p className="text-ui-caption font-medium">
        {m(observation.maskedPlaces > 0 ? "privacyApplied" : "privacyNoMatches")}
      </p>
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 text-ui-caption">
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("maskedValues")}</dt>
          <dd className="break-words font-mono tabular-nums">
            {number.format(observation.maskedValues)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("masked")}</dt>
          <dd className="break-words font-mono tabular-nums">
            {number.format(observation.maskedPlaces)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("maskingMs")}</dt>
          <dd className="break-words font-mono tabular-nums">
            {number.format(Math.round(observation.maskingMs))} ms
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-foreground-subtle">{m("byteChange")}</dt>
          <dd className="break-words font-mono tabular-nums">{signed.format(delta)} B</dd>
        </div>
        <div className="col-span-2 min-w-0">
          <dt className="text-foreground-subtle">{m("bytes")}</dt>
          <dd className="break-words font-mono tabular-nums">
            {number.format(observation.inputBytes)} → {number.format(observation.sentBytes)} B
          </dd>
        </div>
      </dl>
    </div>
  );
}
