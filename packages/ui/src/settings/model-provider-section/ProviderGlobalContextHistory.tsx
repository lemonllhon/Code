import { lazy, useState } from "react";
import { useProviderUsageStats } from "@/hooks/useProviderUsageStats.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Card, CardContent } from "@/components/ui/card.js";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { UsageChartLoadBoundary } from "@/settings/usage-stats/UsageChartLoadBoundary.js";
import { useProviderManagementCopy } from "./providerManagementCopy.js";
const Chart = lazy(() =>
  import("@/v4/composer/SessionContextTrendChart.js").then((v) => ({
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
}: {
  providerId?: string;
  providerName?: string;
} = {}) {
  const m = useProviderManagementCopy(),
    { locale } = useLCodeIntl();
  const [range, setRange] = useState<"24h" | "7d" | "30d">("7d");
  const [selectedProvider, setSelectedProvider] = useState("@all"),
    [session, setSession] = useState("@all");
  const provider = providerId ?? selectedProvider;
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
      v.status === "completed" &&
      v.contextUsedTokens != null,
  );
  const sessions = [...new Set(records.map((v) => v.sessionId))];
  const selected = sessions.includes(session) ? session : "@all";
  const requests = records
    .filter((v) => selected === "@all" || v.sessionId === selected)
    .sort((a, b) => a.startedAt - b.startedAt);
  const samples = requests.map((v) => ({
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
  const providers = [
    ...new Set([
      ...(snapshot?.providers ?? []).map((v) => v.providerId),
      ...(snapshot?.requests ?? []).map((v) => v.providerId),
      ...(provider !== "@all" ? [provider] : []),
    ]),
  ];
  const n = (v: number | null | undefined) =>
    v == null ? m("unknown") : new Intl.NumberFormat(locale).format(v);
  return (
    <div
      className="space-y-3"
      data-testid={providerId ? "provider-context-history" : "global-context-history"}
      data-provider-id={providerId}
    >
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
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="@all">{m("allProviders")}</SelectItem>
              {providers.map((id) => (
                <SelectItem key={id} value={id}>
                  {id}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select value={selected} onValueChange={setSession}>
          <SelectTrigger aria-label={m("session")} className="w-full min-w-0">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="@all">{m("allSessions")}</SelectItem>
            {sessions.map((id) => (
              <SelectItem key={id} value={id}>
                {id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-ui-caption text-foreground-subtle">
        {providerId
          ? `${m("providerTrendHelp")}${providerName ? ` · ${providerName}` : ""}`
          : m("trendHelp")}
      </p>
      <Card size="sm" className="min-w-0">
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-ui-base font-medium">
              {m(providerId ? "providerRequestTrend" : "requestTrend")}
            </h3>
            <Button size="sm" variant="outline" disabled={usage.loading} onClick={usage.refresh}>
              {m("viewUsage")}
            </Button>
          </div>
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
            <p role="status" className="text-ui-caption text-foreground-subtle">
              {usage.loading ? m("loading") : usage.error ? m("unavailable") : m("empty")}
            </p>
          )}
          <p className="text-ui-xs text-foreground-subtle">
            {m("sampleLimit")} · {n(snapshot?.requests.length)} / {n(snapshot?.totalRequests)}
          </p>
          {usage.error && samples.length ? (
            <p role="alert" className="text-ui-caption text-destructive">
              {m("unavailable")}
            </p>
          ) : null}
        </CardContent>
      </Card>
      {requests.length ? (
        <div className="grid min-w-0 gap-2 @min-[38rem]:grid-cols-2">
          {requests
            .slice(-6)
            .reverse()
            .map((v) => (
              <Card key={v.id} size="sm" className="min-w-0">
                <CardContent className="space-y-1 text-ui-caption">
                  <p className="break-all font-medium">
                    {v.providerId} · {v.modelId}
                  </p>
                  <p className="break-all text-foreground-subtle">
                    {v.sessionId} · {new Date(v.startedAt).toLocaleString(locale)}
                  </p>
                  <p className="break-words font-mono">
                    {m("requestTokens")}: {n(v.contextUsedTokens)} / {n(v.contextWindowTokens)}
                  </p>
                  <p>
                    {m("threshold")}:{" "}
                    {v.contextPolicy?.enabled === false
                      ? m("disabled")
                      : n(v.contextPolicy?.thresholdTokens)}
                  </p>
                </CardContent>
              </Card>
            ))}
        </div>
      ) : null}
      <p className="text-ui-xs text-foreground-subtle">{m("retention")}</p>
    </div>
  );
}
