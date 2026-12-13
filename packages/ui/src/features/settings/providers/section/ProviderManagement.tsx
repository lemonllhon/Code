import { useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { useProviderUsageStats } from "@/features/settings/usage-stats/hooks/useProviderUsageStats.js";
import { useProviderAccounts } from "@/features/settings/providers/hooks/useProviderAccounts.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { ProviderLogo } from "./ProviderLogo.js";
import { ProviderQuotaCard } from "@/features/settings/usage-stats/ProviderQuotaCard.js";
import { ApiProviderQuotaSection } from "./ApiProviderQuotaSection.js";
import { ProviderRoutingDiagnosticsCard } from "./ProviderRoutingDiagnosticsCard.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";

function Quotas({ provider }: { provider: ProviderSettingsFormProvider }) {
  const { view } = useProviderAccounts();
  const m = useProviderManagementCopy();
  const channel =
    provider.config.access?.type === "oauth-account" ? provider.config.access.channelId : null;
  const accounts = view?.accounts.filter((v) => v.channelId === channel) ?? [];
  return (
    <div className="space-y-3">
      <h3 className="text-ui-base font-medium">{m("quota")}</h3>
      {accounts.map((account) => (
        <ProviderQuotaCard
          key={account.connectionId}
          account={account}
          providerName={provider.providerName ?? provider.providerId}
          revision={view?.revision ?? 0}
          refreshEpoch={0}
        />
      ))}
    </div>
  );
}
export function ProviderManagement({
  provider,
  connection,
  models,
  policy,
  onDelete,
}: {
  provider: ProviderSettingsFormProvider;
  connection: ReactNode;
  models: ReactNode;
  policy: ReactNode;
  onDelete?: () => void;
}) {
  const m = useProviderManagementCopy();
  const { intl, locale } = useLCodeIntl();
  const [tab, setTab] = useState("overview");
  const [range, setRange] = useState<"24h" | "7d" | "30d">("7d");
  const usage = useProviderUsageStats({
    connectionType: "all",
    providerId: provider.providerId,
    range,
    limit: 100,
  });
  const n = (v: number) => new Intl.NumberFormat(locale).format(v);
  const summary = usage.snapshot?.summary;
  const observed = usage.snapshot?.requests.find((v) => v.privacy)?.privacy;
  const status = provider.enabled
    ? provider.executable
      ? m("available")
      : m("issues")
    : m("disabled");
  const statusTone = provider.enabled ? (provider.executable ? "success" : "warning") : "neutral";
  return (
    <section
      className="@container min-w-0 space-y-3"
      data-testid="provider-management"
      data-provider-id={provider.providerId}
    >
      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-3">
        <div className="sticky top-0 z-10 min-w-0 space-y-2 bg-card pb-2">
          <div className="flex min-w-0 items-center gap-2">
            <ProviderLogo
              logo={provider.config.logo}
              channelId={
                provider.config.access?.type === "oauth-account"
                  ? provider.config.access.channelId
                  : undefined
              }
              className="size-6"
            />
            <h2 className="min-w-0 break-words text-ui-lg font-medium">
              {provider.providerName ?? provider.providerId}
            </h2>
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              <SettingsStatusBadge tone={statusTone} showDot>
                {status}
              </SettingsStatusBadge>
              {onDelete ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-testid="provider-management-delete-button"
                  aria-label={intl.formatMessage({
                    id: "settings.modelProvider.deleteProviderAction",
                  })}
                  title={intl.formatMessage({
                    id: "settings.modelProvider.deleteProviderAction",
                  })}
                  className="text-foreground-subtle hover:bg-destructive/10 hover:text-destructive"
                  onClick={onDelete}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </div>
          {/* overflow-x-auto 会隐式开启纵向滚动，标签的绝对定位指示器可撑出几像素溢出。 */}
          <div className="min-w-0 overflow-x-auto overflow-y-hidden">
            <TabsList
              className="min-w-max border border-border bg-surface p-0.5"
              aria-label={m("provider")}
            >
              {["overview", "connection", "models", "policy", "diagnostics"].map((v) => (
                <TabsTrigger key={v} value={v} className="px-2.5 text-ui-sm">
                  {m(v)}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        </div>
        <TabsContent value="overview" className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-ui-caption text-foreground-subtle">{m("usage")}</span>
            <div className="flex items-center gap-2">
              <Select value={range} onValueChange={(v) => setRange(v as typeof range)}>
                <SelectTrigger aria-label={m("range")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["24h", "7d", "30d"].map((v, index) => (
                    <SelectItem key={v} value={v}>
                      {m(["day", "week", "month"][index]!)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button size="sm" variant="outline" disabled={usage.loading} onClick={usage.refresh}>
                {m("viewUsage")}
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 @min-[38rem]:grid-cols-4">
            {[
              ["activeModels", provider.models.filter((v) => v.selectable).length],
              ["requests", summary?.requestCount],
              ["tokens", summary?.knownUsageRequests ? summary.totalTokens : undefined],
              ["failures", summary?.errorCount],
            ].map(([label, value]) => (
              <Card
                key={label}
                size="sm"
                className="min-w-0 rounded-lg border-border/80 bg-surface/45 shadow-none"
              >
                <CardContent className="space-y-1">
                  <p className="text-ui-xs text-foreground-subtle">{m(String(label))}</p>
                  <p className="break-all font-mono text-ui-lg tabular-nums">
                    {typeof value === "number" ? n(value) : m("unknown")}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
          <p role="status" className="text-ui-caption text-foreground-subtle">
            {usage.error ? m("unavailable") : usage.loading ? m("loading") : m("retention")}
          </p>
          {provider.config.access?.type === "oauth-account" ? (
            <Quotas provider={provider} />
          ) : (
            <ApiProviderQuotaSection provider={provider} />
          )}
        </TabsContent>
        <TabsContent
          value="connection"
          forceMount
          hidden={tab !== "connection"}
          className="min-w-0"
        >
          {connection}
        </TabsContent>
        <TabsContent value="models" forceMount hidden={tab !== "models"} className="min-w-0">
          {models}
        </TabsContent>
        <TabsContent
          value="policy"
          forceMount
          hidden={tab !== "policy"}
          className="min-w-0 space-y-3"
        >
          {policy}
        </TabsContent>
        <TabsContent value="diagnostics" className="min-w-0 space-y-3">
          <Card size="sm" className="rounded-lg border-border/80 bg-surface/45 shadow-none">
            <CardContent className="space-y-2">
              <h3 className="text-ui-base font-medium">
                {m("state")}: {status}
              </h3>
              <p className="break-all font-mono text-ui-sm text-foreground-subtle">
                {provider.providerId} · {provider.config.api?.type ?? m("unknown")}
              </p>
              {provider.issues?.length ? (
                provider.issues.map((issue, index) => (
                  <p key={index} className="break-words text-ui-sm text-warning">
                    {issue.path.join(".")} · {issue.code}
                  </p>
                ))
              ) : (
                <p className="text-ui-sm text-foreground-subtle">{m("noIssues")}</p>
              )}
            </CardContent>
          </Card>
          <ProviderRoutingDiagnosticsCard provider={provider} />
          <Card size="sm" className="rounded-lg border-border/80 bg-surface/45 shadow-none">
            <CardContent className="space-y-2">
              <h3 className="text-ui-base font-medium">{m("lastObservation")}</h3>
              {observed ? (
                <dl className="grid grid-cols-2 gap-2 text-ui-caption">
                  <dt>{m("masked")}</dt>
                  <dd className="font-mono">{n(observed.maskedPlaces)}</dd>
                  <dt>{m("maskingMs")}</dt>
                  <dd className="font-mono">{n(Math.round(observed.maskingMs))} ms</dd>
                  <dt>{m("bytes")}</dt>
                  <dd className="break-words font-mono">
                    {n(observed.inputBytes)} / {n(observed.sentBytes)}
                  </dd>
                </dl>
              ) : (
                <p className="text-ui-caption text-foreground-subtle">{m("noObservation")}</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </section>
  );
}
