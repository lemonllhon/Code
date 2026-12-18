import type { ReactNode } from "react";
import { ShieldCheck, SlidersHorizontal } from "lucide-react";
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
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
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
  const stateBadge = (value: boolean) => (
    <SettingsStatusBadge tone={value ? "success" : "neutral"} shape="pill">
      {value ? m("enabled") : m("disabled")}
    </SettingsStatusBadge>
  );
  if (section === "context")
    return (
      <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-2.5 rounded-lg border border-border/70 bg-surface/25 px-3.5 py-3 text-ui-sm @min-[32rem]:grid-cols-2">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-foreground-subtle">{m("mode")}</dt>
          <dd className="min-w-0 break-words font-medium text-foreground">
            {m(policy.context.mode)}
            {policy.context.mode === "custom"
              ? ` · ${policy.context.targetTokens.toLocaleString()} Token`
              : null}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-foreground-subtle">{m("automatic")}</dt>
          <dd>{stateBadge(policy.context.enabled)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-foreground-subtle">{m("background")}</dt>
          <dd>{stateBadge(policy.context.background)}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-foreground-subtle">{m("native")}</dt>
          <dd className="font-medium text-foreground">
            {m(policy.context.native === "auto" ? "nativeAuto" : "generic")}
          </dd>
        </div>
      </dl>
    );
  return (
    <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-2.5 rounded-lg border border-border/70 bg-surface/25 px-3.5 py-3 text-ui-sm @min-[32rem]:grid-cols-2">
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("secrets")}</dt>
        <dd>{stateBadge(policy.privacy.secrets)}</dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("emails")}</dt>
        <dd>{stateBadge(policy.privacy.emails)}</dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("phones")}</dt>
        <dd>{stateBadge(policy.privacy.phones)}</dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("cnPii")}</dt>
        <dd>{stateBadge(Boolean(policy.privacy.cnPii))}</dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("words")}</dt>
        <dd className="font-mono text-ui-xs tabular-nums text-foreground">
          {policy.privacy.words.length} {m("customWords")}
        </dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("rules")}</dt>
        <dd className="font-mono text-ui-xs tabular-nums text-foreground">
          {policy.privacy.rules.length}
        </dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="text-foreground-subtle">{m("media")}</dt>
        <dd className="min-w-0 break-words text-ui-xs font-medium text-foreground">
          {m(
            policy.privacy.media === "redact"
              ? "mediaRedact"
              : policy.privacy.media === "block"
                ? "mediaBlock"
                : policy.privacy.media === "guide"
                  ? "mediaGuide"
                  : "mediaAllow",
          )}
        </dd>
      </div>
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
      <p role="status" className="text-ui-sm text-foreground-subtle">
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
    <section
      className="min-w-0 overflow-hidden rounded-xl border border-border/85 bg-card"
      data-testid={`provider-policy-${section}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-surface/30 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="flex size-5 shrink-0 items-center justify-center text-foreground-subtle [&_svg]:size-4"
          >
            {section === "context" ? <SlidersHorizontal /> : <ShieldCheck />}
          </span>
          <h3 className="text-ui-base font-medium text-foreground">{m(section)}</h3>
          <SettingsStatusBadge tone={customized ? "brand" : "neutral"} shape="pill">
            {customized ? m("providerCustomized") : m("providerInherited")}
          </SettingsStatusBadge>
        </div>
        {customized ? (
          <Button size="sm" variant="outline" onClick={() => void restore()}>
            {m("restoreGlobal")}
          </Button>
        ) : (
          <Button size="sm" variant="outline" onClick={() => void customize()}>
            {m("customizeProvider")}
          </Button>
        )}
      </div>
      <div className="space-y-3.5 p-4">
        <p className="text-ui-sm text-foreground-subtle">
          {m(section === "context" ? "providerContextHelp" : "providerPrivacyHelp")}
        </p>
        {customized ? (
          <ProviderPolicyEditor
            key={`${providerId}:${section}`}
            section={section}
            embedded
            value={effective}
            onSave={(value) =>
              save(
                section === "context"
                  ? { ...override, context: value.context }
                  : { ...override, privacy: value.privacy },
              )
            }
          />
        ) : (
          <PolicySummary section={section} policy={effective} />
        )}
        {children}
      </div>
      {section === "privacy" ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/70 bg-surface/25 px-4 py-2 text-ui-xs text-foreground-subtle">
          <span>{m("globalMaster")}</span>
          <SettingsStatusBadge
            tone={settings.privacyProtectionEnabled ? "success" : "neutral"}
            shape="pill"
          >
            {settings.privacyProtectionEnabled ? m("protectionOn") : m("protectionOff")}
          </SettingsStatusBadge>
        </div>
      ) : null}
    </section>
  );
}

function ContextObservation({ request }: { request?: ProviderUsageSnapshot["requests"][number] }) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  const policy = request?.contextPolicy;
  return (
    <div className="space-y-2.5 rounded-lg border border-border/70 bg-surface/25 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs font-medium text-foreground-subtle">{m("lastObservation")}</p>
        {request ? (
          <time
            className="font-mono text-ui-xs tabular-nums text-foreground-subtle"
            dateTime={new Date(request.startedAt).toISOString()}
          >
            {new Date(request.startedAt).toLocaleString(locale)}
          </time>
        ) : null}
      </div>
      {policy ? (
        <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-2 text-ui-sm @min-[32rem]:grid-cols-3">
          <div className="space-y-0.5">
            <dt className="text-ui-xs text-foreground-subtle">{m("threshold")}</dt>
            <dd className="font-mono font-medium tabular-nums text-foreground">
              {policy.enabled === false ? m("disabled") : n(policy.thresholdTokens)}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-ui-xs text-foreground-subtle">{m("workingTarget")}</dt>
            <dd className="font-mono font-medium tabular-nums text-foreground">
              {n(policy.workingTargetTokens)}
            </dd>
          </div>
          <div className="space-y-0.5">
            <dt className="text-ui-xs text-foreground-subtle">{m("modelCapacity")}</dt>
            <dd className="font-mono font-medium tabular-nums text-foreground">
              {request?.contextWindowTokens == null ? m("unknown") : n(request.contextWindowTokens)}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-ui-xs text-foreground-subtle">{m("contextUnobserved")}</p>
      )}
      {policy &&
      request?.contextWindowTokens != null &&
      policy.workingTargetTokens > request.contextWindowTokens ? (
        <SettingsNotice tone="warning" surface="inset" testId="context-capacity-limit">
          {m("contextCapacityLimit")}
        </SettingsNotice>
      ) : null}
    </div>
  );
}

function PrivacyObservation({ request }: { request?: ProviderUsageSnapshot["requests"][number] }) {
  const m = useProviderManagementCopy();
  const { locale } = useLCodeIntl();
  return (
    <div className="space-y-2 rounded-lg border border-border/70 bg-surface/25 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs font-medium text-foreground-subtle">{m("lastObservation")}</p>
        {request ? (
          <time
            className="font-mono text-ui-xs tabular-nums text-foreground-subtle"
            dateTime={new Date(request.startedAt).toISOString()}
          >
            {new Date(request.startedAt).toLocaleString(locale)}
          </time>
        ) : null}
      </div>
      <ProviderPrivacyObservation observation={request?.privacy} />
    </div>
  );
}

/** 供应商详情：只展示和编辑当前供应商的作用域；全局设置在独立入口。 */
export function ProviderPolicyPanel({ provider }: { provider: ProviderSettingsFormProvider }) {
  const m = useProviderManagementCopy();
  return (
    <div
      className="min-w-0 space-y-4"
      data-testid="provider-policy-panel"
      data-provider-id={provider.providerId}
    >
      <p className="text-ui-sm text-foreground-subtle">{m("providerPolicyHelp")}</p>
      <ProviderGlobalContextHistory
        providerId={provider.providerId}
        providerName={provider.providerName ?? provider.providerId}
        // 辅助调用可能晚于主请求且零命中；摘要与卡片共用会话快照和刷新入口。
        renderPolicy={(requests, loading, error) => (
          <>
            <ProviderPolicySection providerId={provider.providerId} section="context">
              {loading || error ? (
                <p role="status" className="text-ui-sm text-foreground-subtle">
                  {m(error ? "unavailable" : "loading")}
                </p>
              ) : (
                <ContextObservation request={requests.find((v) => v.contextPolicy)} />
              )}
            </ProviderPolicySection>
            <ProviderPolicySection providerId={provider.providerId} section="privacy">
              {loading || error ? (
                <p role="status" className="text-ui-sm text-foreground-subtle">
                  {m(error ? "unavailable" : "loading")}
                </p>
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
