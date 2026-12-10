import { lazy, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import type { SessionUsageState } from "@lcode/shared/lcode-protocol-v4";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { UsageChartLoadBoundary } from "@/features/settings/usage-stats/UsageChartLoadBoundary.js";

const Chart = lazy(() =>
  import("./SessionContextTrendChart.js").then((module) => ({
    default: module.SessionContextTrendChart,
  })),
);
type Trend = SessionUsageState["contextTrend"];

export function SessionContextTrendContent({
  trend,
  onCloseAutoFocus,
}: {
  trend: Trend;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const { intl, locale } = useLCodeIntl();
  const m = (key: string) => intl.formatMessage({ id: `chat.contextTrend.${key}` });
  const n = (value: number) => new Intl.NumberFormat(locale).format(value);
  return (
    // grid 默认 min-content 轨道会被图表/表格撑宽；显式零最小轨道使手机弹层正文和图表按可用宽度布局。
    <DialogContent className="w-[48rem] grid-cols-1" onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeader className="pr-8">
        <DialogTitle>{m("title")}</DialogTitle>
        <DialogDescription>{m("description")}</DialogDescription>
      </DialogHeader>
      {!trend?.samples.length ? (
        <p className="py-8 text-center text-ui-sm text-foreground-subtle">{m("empty")}</p>
      ) : (
        <>
          <UsageChartLoadBoundary
            scope="session-context-trend"
            resetKeys={[trend.samples]}
            loadingDescription={m("loading")}
          >
            <Chart trend={trend} />
          </UsageChartLoadBoundary>
          {trend.truncated ? (
            <p className="text-ui-sm text-foreground-subtle">{m("truncated")}</p>
          ) : null}
          <DataTableContainer className="max-h-60 max-w-full">
            <DataTable>
              <DataTableHeader>
                <DataTableRow className="hover:bg-transparent">
                  {["time", "event", "model", "used", "capacity", "threshold"].map((key) => (
                    <DataTableHead key={key} className="px-2 py-2 text-ui-sm font-normal">
                      {key === "threshold"
                        ? intl.formatMessage({ id: "settings.providerManagement.threshold" })
                        : m(key)}
                    </DataTableHead>
                  ))}
                </DataTableRow>
              </DataTableHeader>
              <DataTableBody>
                {trend.samples.map((sample) => (
                  <DataTableRow key={sample.id}>
                    <DataTableCell className="whitespace-nowrap px-2 py-2">
                      {new Date(sample.timestamp).toLocaleTimeString(locale)}
                    </DataTableCell>
                    <DataTableCell className="whitespace-nowrap px-2">
                      {m(sample.kind)}
                      {sample.kind === "compact" && sample.tokensBefore !== undefined
                        ? ` (${n(sample.tokensBefore)} → ${n(sample.usedTokens)})`
                        : ""}
                    </DataTableCell>
                    <DataTableCell className="max-w-48 break-words px-2">
                      {sample.modelId ?? m("unknown")}
                    </DataTableCell>
                    <DataTableCell className="px-2 font-mono tabular-nums">
                      {n(sample.usedTokens)}
                    </DataTableCell>
                    <DataTableCell className="px-2 font-mono tabular-nums">
                      {sample.maxTokens === null ? m("unknown") : n(sample.maxTokens)}
                    </DataTableCell>
                    <DataTableCell className="px-2 font-mono tabular-nums">
                      {sample.contextPolicy?.enabled === false
                        ? intl.formatMessage({ id: "settings.providerManagement.disabled" })
                        : sample.contextPolicy
                          ? n(sample.contextPolicy.thresholdTokens)
                          : m("unknown")}
                    </DataTableCell>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          </DataTableContainer>
        </>
      )}
    </DialogContent>
  );
}

export function SessionContextTrend({ trend }: { trend: Trend }) {
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost" className="h-6 px-1 text-ui-xs">
          <ChartNoAxesCombined />
          {intl.formatMessage({ id: "chat.contextTrend.title" })}
        </Button>
      </DialogTrigger>
      {open ? <SessionContextTrendContent trend={trend} /> : null}
    </Dialog>
  );
}
