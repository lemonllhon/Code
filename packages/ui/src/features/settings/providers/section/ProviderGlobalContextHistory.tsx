import { lazy, useState, type ReactNode } from "react";
import { Activity, RefreshCw } from "lucide-react";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import { useProviderUsageStats } from "@/features/settings/usage-stats/hooks/useProviderUsageStats.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { UsageChartLoadBoundary } from "@/features/settings/usage-stats/UsageChartLoadBoundary.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
import { ProviderRequestObservationCard } from "./ProviderRequestObservationCard.js";
const Chart = lazy(() =>
  import("@/features/composer/core/SessionContextTrendChart.js").then((v) => ({
    default: v.SessionContextTrendChart,
  })),
);

/**
 * 查询原账本。全局入口不传 providerId，可切换观察范围；
 * 供应商详情传入 providerId 后只观察该供应商，不写入执行设置。
 */
export function ProviderGlobalContextHistory({
  providerId,
  providerName,
  renderPolicy,
  currentProviders,
}: {
  providerId?: string;
  providerName?: string;
  currentProviders?: readonly Pick<ProviderSettingsFormProvider, "providerId" | "providerName">[];
  renderPolicy?: (
    requests: ProviderUsageSnapshot["requests"],
    loading: boolean,
    error: boolean,
  ) => ReactNode;
} = {}) {
  const m = useProviderManagementCopy(),
    { locale } = useLCodeIntl();
  const [range, setRange] = useState<"24h" | "7d" | "30d">("7d");
  const [selectedProvider, setSelectedProvider] = useState("@all"),
    [session, setSession] = useState("@all");
  const providers = currentProviders ?? [];
  const providerNameById = new Map<string, string>();
  for (const entry of providers) {
    const trimmed = entry.providerName?.trim();
    if (trimmed) providerNameById.set(entry.providerId, trimmed);
  }
  if (providerId && providerName?.trim()) {
    providerNameById.set(providerId, providerName.trim());
  }
  const provider =
    providerId ??
    (selectedProvider === "@all" || providers.some((v) => v.providerId === selectedProvider)
      ? selectedProvider
      : "@all");
  // 历史账本不是当前目录；删除时同步退休选择，避免同 ID 重建后复活旧筛选或继续查询失效 ID。
  if (!providerId && selectedProvider !== provider) {
    setSelectedProvider("@all");
    setSession("@all");
  }
  const usage = useProviderUsageStats({
    connectionType: "all",
    range,
    limit: 100,
    ...(provider !== "@all" ? { providerId: provider } : {}),
  });
  const snapshot = usage.snapshot;
  const records = (snapshot?.requests ?? []).filter(
    (v) =>
      ["main_turn", "subagent", "workflow_child"].includes(v.querySource) &&
      v.status === "completed",
  );
  // 只从同一批账本派生可读会话标识，不另查标题，也不把采样数冒充会话总请求量。
  const sessionGroups = new Map<string, { id: string; count: number; latest: number }>();
  for (const record of records) {
    const group = sessionGroups.get(record.sessionId);
    if (group) {
      group.count++;
      group.latest = Math.max(group.latest, record.startedAt);
    } else
      sessionGroups.set(record.sessionId, {
        id: record.sessionId,
        count: 1,
        latest: record.startedAt,
      });
  }
  const sessions = [...sessionGroups.values()].sort((a, b) => b.latest - a.latest);
  const selected = sessionGroups.has(session) ? session : "@all";
  const date = new Intl.DateTimeFormat(locale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const numbers = new Intl.NumberFormat(locale);
  const sessionLabel = (group: { latest: number; count: number }) =>
    `${date.format(group.latest)} · ${numbers.format(group.count)} ${m("sampledRequests")}`;
  const requests = records
    .filter((v) => selected === "@all" || v.sessionId === selected)
    .sort((a, b) => a.startedAt - b.startedAt);
  const samples = requests
    .filter((v) => v.contextUsedTokens != null)
    .map((v) => ({
      id: v.id,
      timestamp: v.startedAt,
      kind: "request" as const,
      tokenSource: "provider_usage" as const,
      usedTokens: v.contextUsedTokens!,
      maxTokens: v.contextWindowTokens ?? null,
      modelId: v.modelId,
      providerId: v.providerId,
      ...(v.contextPolicy ? { contextPolicy: v.contextPolicy } : {}),
      ...(v.privacy ? { privacy: v.privacy } : {}),
    }));
  const n = (v: number | null | undefined) => (v == null ? m("unknown") : numbers.format(v));
  const recentRequests = requests.slice(-6).reverse();
  return (
    <div
      className="space-y-4"
      data-testid={providerId ? "provider-context-history" : "global-context-history"}
      data-provider-id={providerId}
    >
      <div className="space-y-2 rounded-xl border border-border/80 bg-surface/25 p-3">
        <div
          className={`grid min-w-0 grid-cols-1 gap-2 ${providerId ? "@min-[38rem]:grid-cols-2" : "@min-[38rem]:grid-cols-3"}`}
        >
          <Select value={range} onValueChange={(v) => setRange(v as typeof range)}>
            <SelectTrigger aria-label={m("range")} className="w-full">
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
          {providerId ? null : (
            <Select
              value={provider}
              onValueChange={(v) => {
                setSelectedProvider(v);
                setSession("@all");
              }}
            >
              <SelectTrigger aria-label={m("provider")} className="w-full min-w-0">
                <SelectValue>
                  <span className="truncate">
                    {provider === "@all"
                      ? m("allProviders")
                      : providers.find((v) => v.providerId === provider)?.providerName?.trim() ||
                        provider}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="@all">{m("allProviders")}</SelectItem>
                {providers.map((entry) => (
                  <SelectItem
                    key={entry.providerId}
                    value={entry.providerId}
                    textValue={entry.providerName?.trim() || entry.providerId}
                    data-provider-id={entry.providerId}
                  >
                    <span className="block min-w-0 space-y-0.5">
                      <span className="block">
                        {entry.providerName?.trim() || entry.providerId}
                      </span>
                      {entry.providerName?.trim() &&
                      entry.providerName.trim() !== entry.providerId ? (
                        <span className="block break-all font-mono text-ui-xs text-foreground-subtle">
                          {entry.providerId}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={selected} onValueChange={setSession}>
            <SelectTrigger aria-label={m("session")} className="w-full min-w-0">
              <SelectValue>
                <span className="truncate">
                  {selected === "@all"
                    ? m("allSessions")
                    : sessionLabel(sessionGroups.get(selected)!)}
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="@all">{m("allSessions")}</SelectItem>
              {sessions.map((group) => (
                <SelectItem
                  key={group.id}
                  value={group.id}
                  textValue={sessionLabel(group)}
                  data-session-id={group.id}
                >
                  <span className="block min-w-0 space-y-0.5">
                    <span className="block">{sessionLabel(group)}</span>
                    <span className="block break-all font-mono text-ui-xs text-foreground-subtle">
                      {group.id}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-ui-xs leading-5 text-foreground-subtle">
          {providerId
            ? `${m("providerTrendHelp")}${providerName ? ` · ${providerName}` : ""}`
            : `${m("trendHelp")} ${m("providerCatalogHelp")}`}
        </p>
      </div>
      <section className="min-w-0 overflow-hidden rounded-xl border border-border/85 bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-surface/30 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="flex size-5 shrink-0 items-center justify-center text-foreground-subtle [&_svg]:size-4"
            >
              <Activity />
            </span>
            <div className="min-w-0">
              <h3 className="text-ui-base font-medium text-foreground">
                {m(providerId ? "providerRequestTrend" : "requestTrend")}
              </h3>
              {snapshot ? (
                <p
                  data-testid="provider-context-sample-summary"
                  className="text-ui-xs tabular-nums text-foreground-subtle"
                >
                  {n(new Set(requests.map((v) => v.sessionId)).size)} {m("sampledSessions")} ·{" "}
                  {n(samples.length)} {m("plottedRequests")}
                  {requests.length > samples.length ? (
                    <>
                      {" "}
                      · {n(requests.length - samples.length)} {m("unknownContextRequests")}
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
          </div>
          <Button size="sm" variant="outline" disabled={usage.loading} onClick={usage.refresh}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {m("viewUsage")}
          </Button>
        </div>
        <div className="space-y-3 p-4">
          {samples.length ? (
            <UsageChartLoadBoundary
              scope="global-context-history"
              resetKeys={[provider, selected, range]}
              loadingDescription={m("loading")}
            >
              <Chart
                trend={{
                  samples,
                  truncated: (snapshot?.totalRequests ?? 0) > (snapshot?.requests.length ?? 0),
                }}
                disconnected={selected === "@all"}
              />
            </UsageChartLoadBoundary>
          ) : (
            <p
              role="status"
              className="rounded-lg border border-dashed border-border bg-surface/20 px-4 py-8 text-center text-ui-sm text-foreground-subtle"
            >
              {usage.loading
                ? m("loading")
                : usage.error
                  ? m("unavailable")
                  : requests.length
                    ? m("noContextSamples")
                    : m("empty")}
            </p>
          )}
          {usage.error && samples.length ? (
            <SettingsNotice tone="destructive" surface="inset">
              {m("unavailable")}
            </SettingsNotice>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-surface/25 px-4 py-2 text-ui-xs tabular-nums text-foreground-subtle">
          <span>
            {m("sampleLimit")} · {n(snapshot?.requests.length)} / {n(snapshot?.totalRequests)}
          </span>
          <span>{m("retention")}</span>
        </div>
      </section>
      {recentRequests.length ? (
        <div className="space-y-2.5">
          <div className="grid min-w-0 gap-3 @min-[38rem]:grid-cols-2">
            {recentRequests.map((v) => (
              <ProviderRequestObservationCard
                key={v.id}
                request={v}
                providerDisplayName={providerNameById.get(v.providerId)}
              />
            ))}
          </div>
          <p className="text-ui-xs text-foreground-subtle">{m("privacyObservationHelp")}</p>
        </div>
      ) : null}
      {renderPolicy?.([...requests].reverse(), usage.loading, Boolean(usage.error))}
    </div>
  );
}
