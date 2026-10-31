import type { ReactNode } from "react";
import {
  resolveProviderExecutionPolicyForProvider,
  type EffectiveProviderExecutionPolicy,
  type ProviderExecutionPolicyOverride,
} from "@lcode/shared";
import { useSettings } from "@/hooks/useSettingService.js";
import { useProviderUsageStats } from "@/hooks/useProviderUsageStats.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import type { ProviderSettingsFormProvider } from "@/lib/providerSettingsFormTypes.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { ProviderGlobalContextHistory } from "./ProviderGlobalContextHistory.js";
import { ProviderPolicyEditor } from "./ProviderPolicyEditor.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

type PolicySection = "context" | "privacy";

function PolicySummary({
  section,
  policy,
}: {
  section: PolicySection;
  policy: EffectiveProviderExecutionPolicy;
}) {
  const m = useProviderManagementCopy();
  const state = (value: boolean) => (value ? m("enabled") : m("disabled"));
  if (section === "context")
    return (
      <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-ui-caption @min-[32rem]:grid-cols-2">
        <dt className="text-foreground-subtle">{m("mode")}</dt>
        <dd className="min-w-0 break-words">
          {m(policy.context.mode)}
          {policy.context.mode === "custom"
            ? ` · ${policy.context.targetTokens.toLocaleString()} Token`
            : null}
        </dd>
        <dt className="text-foreground-subtle">{m("automatic")}</dt>
        <dd>{state(policy.context.enabled)}</dd>
        <dt className="text-foreground-subtle">{m("background")}</dt>
        <dd>{state(policy.context.background)}</dd>
        <dt className="text-foreground-subtle">{m("native")}</dt>
        <dd>{m(policy.context.native === "auto" ? "nativeAuto" : "generic")}</dd>
      </dl>
    );
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-ui-caption @min-[32rem]:grid-cols-2">
      <dt className="text-foreground-subtle">{m("secrets")}</dt>
      <dd>{state(policy.privacy.secrets)}</dd>
      <dt className="text-foreground-subtle">{m("emails")}</dt>
      <dd>{state(policy.privacy.emails)}</dd>
      <dt className="text-foreground-subtle">{m("phones")}</dt>
      <dd>{state(policy.privacy.phones)}</dd>
      <dt className="text-foreground-subtle">{m("words")}</dt>
      <dd>
        {policy.privacy.words.length} {m("customWords")}
      </dd>
      <dt className="text-foreground-subtle">{m("rules")}</dt>
      <dd>{policy.privacy.rules.length}</dd>
    </dl>
  );
}

function ProviderPolicySection({
  providerId,
  section,
  children,
}: {
  providerId: string;
  section: PolicySection;
  children?: ReactNode;
}) {
  const { settings, update } = useSettings();
  const m = useProviderManagementCopy();
  if (!settings)
    return (
      <p role="status" className="text-ui-caption text-foreground-subtle">
        {m("loading")}
      </p>
    );
  const effective = resolveProviderExecutionPolicyForProvider(
    settings.providerExecutionPolicy,
    providerId,
  );
  const override = settings.providerExecutionPolicy?.providers?.[providerId];
  const customized = Boolean(override?.[section]);
  const save = (next: ProviderExecutionPolicyOverride) =>
    update({ providerExecutionPolicy: { providers: { [providerId]: next } } });
  const customize = () =>
    save(
      section === "context"
        ? { ...override, context: effective.context }
        : { ...override, privacy: effective.privacy },
    );
  const restore = () => {
    const next: ProviderExecutionPolicyOverride = {};
    if (section !== "context" && override?.context) next.context = override.context;
    if (section !== "privacy" && override?.privacy) next.privacy = override.privacy;
    return save(next);
  };
  return (
    <Card size="sm" className="min-w-0" data-testid={`provider-policy-${section}`}>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui-base font-medium">{m(section)}</h3>
          <span className="text-ui-caption text-foreground-subtle">
            {customized ? m("providerCustomized") : m("providerInherited")}
          </span>
        </div>
        <p className="text-ui-caption text-foreground-subtle">
          {m(section === "context" ? "providerContextHelp" : "providerPrivacyHelp")}
        </p>
        {customized ? (
          <div className="space-y-3">
            <ProviderPolicyEditor
              key={`${providerId}:${section}`}
              section={section}
              value={effective}
              onSave={(value) =>
                save(
                  section === "context"
                    ? { ...override, context: value.context }
                    : { ...override, privacy: value.privacy },
                )
              }
            />
            <Button size="sm" variant="outline" onClick={() => void restore()}>
              {m("restoreGlobal")}
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <PolicySummary section={section} policy={effective} />
            <Button size="sm" variant="outline" onClick={() => void customize()}>
              {m("customizeProvider")}
            </Button>
          </div>
        )}
        {children}
        {section === "privacy" ? (
          <p className="text-ui-xs text-foreground-subtle">
            {m("globalMaster")}:{" "}
            {settings.privacyProtectionEnabled ? m("protectionOn") : m("protectionOff")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ContextObservation({
  policy,
}: {
  policy: { enabled?: boolean; thresholdTokens: number; workingTargetTokens: number } | undefined;
}) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p className="text-ui-caption text-foreground-subtle">{m("lastObservation")}</p>
      {policy ? (
        <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-ui-caption @min-[32rem]:grid-cols-2">
          <dt className="text-foreground-subtle">{m("threshold")}</dt>
          <dd className="font-mono">
            {policy.enabled === false ? m("disabled") : n(policy.thresholdTokens)}
          </dd>
          <dt className="text-foreground-subtle">{m("workingTarget")}</dt>
          <dd className="font-mono">{n(policy.workingTargetTokens)}</dd>
        </dl>
      ) : (
        <p className="text-ui-caption text-foreground-subtle">{m("noObservation")}</p>
      )}
    </div>
  );
}

function PrivacyObservation({
  observation,
}: {
  observation:
    | {
        maskedPlaces: number;
        maskingMs: number;
        inputBytes: number;
        sentBytes: number;
      }
    | undefined;
}) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p className="text-ui-caption text-foreground-subtle">{m("lastObservation")}</p>
      {observation ? (
        <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-ui-caption @min-[32rem]:grid-cols-2">
          <dt className="text-foreground-subtle">{m("masked")}</dt>
          <dd className="font-mono">{n(observation.maskedPlaces)}</dd>
          <dt className="text-foreground-subtle">{m("maskingMs")}</dt>
          <dd className="font-mono">{n(Math.round(observation.maskingMs))} ms</dd>
          <dt className="text-foreground-subtle">{m("bytes")}</dt>
          <dd className="break-words font-mono">
            {n(observation.inputBytes)} / {n(observation.sentBytes)}
          </dd>
        </dl>
      ) : (
        <p className="text-ui-caption text-foreground-subtle">{m("noObservation")}</p>
      )}
    </div>
  );
}

/** 供应商详情：只展示和编辑当前供应商的作用域；全局设置在独立入口。 */
export function ProviderPolicyPanel({ provider }: { provider: ProviderSettingsFormProvider }) {
  const m = useProviderManagementCopy();
  const usage = useProviderUsageStats({
    connectionType: "all",
    providerId: provider.providerId,
    range: "7d",
    limit: 100,
  });
  const latestContext = usage.snapshot?.requests.find((v) => v.contextPolicy)?.contextPolicy;
  const latestPrivacy = usage.snapshot?.requests.find((v) => v.privacy)?.privacy;
  return (
    <div
      className="min-w-0 space-y-3"
      data-testid="provider-policy-panel"
      data-provider-id={provider.providerId}
    >
      <p className="text-ui-caption text-foreground-subtle">{m("providerPolicyHelp")}</p>
      <ProviderGlobalContextHistory
        providerId={provider.providerId}
        providerName={provider.providerName ?? provider.providerId}
      />
      <ProviderPolicySection providerId={provider.providerId} section="context">
        <ContextObservation policy={latestContext} />
      </ProviderPolicySection>
      <ProviderPolicySection providerId={provider.providerId} section="privacy">
        <PrivacyObservation observation={latestPrivacy} />
      </ProviderPolicySection>
    </div>
  );
}
