import { ListOrdered } from "lucide-react";
import type { ProviderUsageSnapshot } from "@lcode/shared";
import {
  DataTable,
  DataTableBody,
  DataTableCell,
  DataTableContainer,
  DataTableHead,
  DataTableHeader,
  DataTableRow,
} from "@/components/controls/DataTable.js";
import { Button } from "@/components/ui/button.js";
import { ProviderLogo } from "@/features/settings/providers/section/ProviderLogo.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";
import {
  UsageStatusBadge,
  UsageSurfaceCard,
  type UsageStatusTone,
} from "./UsageDashboardPrimitives.js";
import { formatCompactNumber } from "./UsageStatsUiParts.js";

export function resolveProviderChannelId(
  providerId: string,
  authChannelId?: string | null,
): string | undefined {
  if (authChannelId?.trim()) return authChannelId.trim();
  if (providerId.startsWith("oauth:")) return providerId.slice(6);
  return undefined;
}

function requestStatusTone(status: string): UsageStatusTone {
  if (status === "completed") return "success";
  if (status === "error") return "destructive";
  return "neutral";
}

export function ProviderUsageRequests({
  snapshot,
  accountLabel,
  providerLabel,
  onPage,
}: {
  snapshot: ProviderUsageSnapshot;
  accountLabel: (id: string | null) => string;
  providerLabel: (id: string) => string;
  onPage: (offset: number) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const m = (key: string) => intl.formatMessage({ id: `settings.oauthUsage.${key}` });
  return (
    <UsageSurfaceCard
      ariaLabel={m("recent")}
      icon={<ListOrdered />}
      title={m("recent")}
      badge={
        <span className="rounded-md bg-surface px-1.5 py-0.5 font-mono text-ui-xs tabular-nums text-foreground-subtle">
          {snapshot.totalRequests}
        </span>
      }
      contentClassName="p-0"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 text-ui-sm">
          <span className="text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.oauthUsage.page" },
              {
                start: snapshot.totalRequests ? snapshot.offset + 1 : 0,
                end: Math.min(snapshot.offset + snapshot.requests.length, snapshot.totalRequests),
                total: snapshot.totalRequests,
              },
            )}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={snapshot.offset === 0}
              onClick={() => onPage(Math.max(0, snapshot.offset - snapshot.limit))}
            >
              {m("previous")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={snapshot.offset + snapshot.limit >= snapshot.totalRequests}
              onClick={() => onPage(snapshot.offset + snapshot.limit)}
            >
              {m("next")}
            </Button>
          </div>
        </div>
      }
    >
      <DataTableContainer className="rounded-none border-0 bg-transparent">
        <DataTable>
          <DataTableHeader>
            <DataTableRow className="hover:bg-transparent">
              {["time", "provider", "account", "model", "status", "tokens", "duration"].map(
                (key) => (
                  <DataTableHead
                    key={key}
                    className={cn(
                      "px-3 py-2.5 text-ui-xs font-medium first:pl-4 last:pr-4",
                      (key === "tokens" || key === "duration") && "text-right",
                    )}
                  >
                    {m(key)}
                  </DataTableHead>
                ),
              )}
            </DataTableRow>
          </DataTableHeader>
          <DataTableBody>
            {snapshot.requests.map((request) => {
              const channelId = resolveProviderChannelId(request.providerId, request.authChannelId);
              return (
                <DataTableRow key={request.id}>
                  <DataTableCell className="whitespace-nowrap py-2.5 pl-4 pr-3 font-mono text-ui-xs tabular-nums text-foreground-subtle">
                    {new Date(request.startedAt).toLocaleString(locale)}
                  </DataTableCell>
                  <DataTableCell className="max-w-40 break-words px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {channelId ? (
                        <ProviderLogo
                          channelId={channelId}
                          className="size-3.5 shrink-0 rounded-sm"
                        />
                      ) : null}
                      <span className="min-w-0 break-words">
                        {providerLabel(request.providerId)}
                      </span>
                    </div>
                  </DataTableCell>
                  <DataTableCell className="max-w-40 break-words px-3 py-2.5">
                    {accountLabel(request.accountConnectionId)}
                  </DataTableCell>
                  <DataTableCell className="max-w-44 break-words px-3 py-2.5 font-mono text-ui-xs">
                    {request.modelId}
                  </DataTableCell>
                  <DataTableCell className="whitespace-nowrap px-3 py-2.5">
                    <UsageStatusBadge tone={requestStatusTone(request.status)}>
                      {m(`status.${request.status}`)}
                    </UsageStatusBadge>
                  </DataTableCell>
                  <DataTableCell className="px-3 py-2.5 text-right font-mono tabular-nums">
                    {request.totalTokens === null
                      ? m("unknown")
                      : formatCompactNumber(locale, request.totalTokens)}
                    {request.chargedCredits !== undefined ? (
                      <div className="text-ui-xs text-foreground-subtle">
                        {intl.formatMessage(
                          { id: "settings.oauthUsage.chargedCredits" },
                          { amount: String(request.chargedCredits) },
                        )}
                      </div>
                    ) : null}
                  </DataTableCell>
                  <DataTableCell className="whitespace-nowrap py-2.5 pl-3 pr-4 text-right font-mono tabular-nums text-foreground-subtle">
                    {request.durationMs === null
                      ? m("unknown")
                      : `${Math.round(request.durationMs)} ms`}
                  </DataTableCell>
                </DataTableRow>
              );
            })}
          </DataTableBody>
        </DataTable>
      </DataTableContainer>
      {!snapshot.requests.length ? (
        <p className="px-4 py-6 text-center text-ui-sm text-foreground-subtle">{m("empty")}</p>
      ) : null}
    </UsageSurfaceCard>
  );
}
