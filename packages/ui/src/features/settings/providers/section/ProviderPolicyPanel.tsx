import type { ReactNode } from "react";
import {
  resolveProviderExecutionPolicyForProvider,
  type EffectiveProviderExecutionPolicy,
  type ProviderExecutionPolicyOverride,
  type ProviderUsageSnapshot,
} from "@lcode/shared";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { Button } from "@/components/ui/button.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { ProviderGlobalContextHistory } from "./ProviderGlobalContextHistory.js";
import { ProviderPrivacyObservation } from "./ProviderPrivacyObservation.js";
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

function ContextObservation({ request }: { request?: ProviderUsageSnapshot["requests"][number] }) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  const policy = request?.contextPolicy;
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p className="text-ui-caption text-foreground-subtle">{m("lastObservation")}</p>
      {request ? (
        <time
          className="block text-ui-xs text-foreground-subtle"
          dateTime={new Date(request.startedAt).toISOString()}
        >
          {new Date(request.startedAt).toLocaleString(locale)}
        </time>
      ) : null}
      {policy ? (
        <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-ui-caption @min-[32rem]:grid-cols-2">
          <dt className="text-foreground-subtle">{m("threshold")}</dt>
          <dd className="font-mono">
            {policy.enabled === false ? m("disabled") : n(policy.thresholdTokens)}
          </dd>
          <dt className="text-foreground-subtle">{m("workingTarget")}</dt>
          <dd className="font-mono">{n(policy.workingTargetTokens)}</dd>
          <dt className="text-foreground-subtle">{m("modelCapacity")}</dt>
          <dd className="font-mono">
            {request?.contextWindowTokens == null ? m("unknown") : n(request.contextWindowTokens)}
          </dd>
        </dl>
      ) : (
        <p className="text-ui-caption text-foreground-subtle">{m("contextUnobserved")}</p>
      )}
      {policy &&
      request?.contextWindowTokens != null &&
      policy.workingTargetTokens > request.contextWindowTokens ? (
        <p data-testid="context-capacity-limit" className="text-ui-caption text-foreground-subtle">
          {m("contextCapacityLimit")}
        </p>
      ) : null}
    </div>
  );
}

function PrivacyObservation({ request }: { request?: ProviderUsageSnapshot["requests"][number] }) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p className="text-ui-caption text-foreground-subtle">{m("lastObservation")}</p>
      {request ? (
        <time
          className="block text-ui-xs text-foreground-subtle"
          dateTime={new Date(request.startedAt).toISOString()}
        >
          {new Date(request.startedAt).toLocaleString(locale)}
        </time>
      ) : null}
      <ProviderPrivacyObservation observation={request?.privacy} />
    </div>
  );
}

/** 供应商详情：只展示和编辑当前供应商的作用域；全局设置在独立入口。 */
export function ProviderPolicyPanel({ provider }: { provider: ProviderSettingsFormProvider }) {
  const m = useProviderManagementCopy();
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
        // 辅助调用可能晚于主请求且零命中；摘要与卡片共用会话快照和刷新入口。
        renderPolicy={(requests, loading, error) => (
          <>
            <ProviderPolicySection providerId={provider.providerId} section="context">
              {loading || error ? (
                <p role="status">{m(error ? "unavailable" : "loading")}</p>
              ) : (
                <ContextObservation request={requests.find((v) => v.contextPolicy)} />
              )}
            </ProviderPolicySection>
            <ProviderPolicySection providerId={provider.providerId} section="privacy">
              {loading || error ? (
                <p role="status">{m(error ? "unavailable" : "loading")}</p>
              ) : (
                <PrivacyObservation request={requests.find((v) => v.privacy)} />
              )}
            </ProviderPolicySection>
          </>
        )}
      />
    </div>
  );
}
