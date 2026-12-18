import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, RotateCcw } from "lucide-react";
import {
  buildSanitizedMemoryBreakdownExport,
  classifyFullStackMemoryBreakdown,
  type FullStackMemoryRole,
  type ResourceUsageSnapshot,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { clampPercent, formatBytes } from "./resourceUsageView.js";

const ROLE_LABEL_IDS: Record<FullStackMemoryRole, string> = {
  electron: "resourceManager.breakdown.role.electron",
  host: "resourceManager.breakdown.role.host",
  agent: "resourceManager.breakdown.role.agent",
  execd: "resourceManager.breakdown.role.execd",
  lsp: "resourceManager.breakdown.role.lsp",
  mcp: "resourceManager.breakdown.role.mcp",
  other: "resourceManager.breakdown.role.other",
};

export interface MemoryBreakdownPanelProps {
  getSnapshot?: () => Promise<ResourceUsageSnapshot>;
  initialSnapshot?: ResourceUsageSnapshot | null;
  onRestartIdleLsp?: () => Promise<void>;
  onExportSanitized?: (jsonText: string) => void;
}

/**
 * 按需点击式全栈进程内存拆解面板：零后台定时器，仅在首次打开或手动点击「采集快照」时采样一次。
 */
export function MemoryBreakdownPanel({
  getSnapshot,
  initialSnapshot = null,
  onRestartIdleLsp,
  onExportSanitized,
}: MemoryBreakdownPanelProps) {
  const { intl } = useLCodeIntl();
  const [snapshot, setSnapshot] = useState<ResourceUsageSnapshot | null>(initialSnapshot);
  const [loading, setLoading] = useState(false);
  const [restartingLsp, setRestartingLsp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const capturedOnceRef = useRef(Boolean(initialSnapshot));

  const captureOnce = useCallback(async () => {
    if (!getSnapshot) {
      setError(intl.formatMessage({ id: "resourceManager.unavailable" }));
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const next = await getSnapshot();
      setSnapshot(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [getSnapshot, intl]);

  useEffect(() => {
    if (capturedOnceRef.current || !getSnapshot) return;
    capturedOnceRef.current = true;
    void captureOnce();
  }, [captureOnce, getSnapshot]);

  const breakdown = useMemo(
    () => (snapshot ? classifyFullStackMemoryBreakdown(snapshot) : null),
    [snapshot],
  );

  const handleExport = () => {
    if (!breakdown) return;
    const payload = JSON.stringify(buildSanitizedMemoryBreakdownExport(breakdown), null, 2);
    if (onExportSanitized) {
      onExportSanitized(payload);
    } else if (typeof document !== "undefined" && typeof URL !== "undefined") {
      const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `lcode-memory-breakdown-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
    }
    setNotice(intl.formatMessage({ id: "resourceManager.breakdown.exported" }));
  };

  const handleRestartLsp = async () => {
    if (!onRestartIdleLsp || restartingLsp) return;
    setRestartingLsp(true);
    try {
      await onRestartIdleLsp();
      await captureOnce();
    } finally {
      setRestartingLsp(false);
    }
  };

  return (
    <section
      data-testid="resource-manager-breakdown"
      className="mx-auto flex max-w-4xl flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "resourceManager.breakdown.title" })}
          </h2>
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "resourceManager.breakdown.subtitle" })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="memory-breakdown-capture"
            disabled={loading || !getSnapshot}
            onClick={() => void captureOnce()}
          >
            <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
            {intl.formatMessage({
              id: loading
                ? "resourceManager.breakdown.capturing"
                : "resourceManager.breakdown.capture",
            })}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="memory-breakdown-export"
            disabled={!breakdown}
            onClick={handleExport}
          >
            <Download className="mr-1.5 size-3.5" aria-hidden="true" />
            {intl.formatMessage({ id: "resourceManager.breakdown.export" })}
          </Button>
          {onRestartIdleLsp && breakdown?.lspByLanguage.length ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="memory-breakdown-restart-lsp"
              disabled={restartingLsp}
              onClick={() => void handleRestartLsp()}
            >
              <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
              {intl.formatMessage({
                id: restartingLsp
                  ? "resourceManager.breakdown.restartingLsp"
                  : "resourceManager.breakdown.restartIdleLsp",
              })}
            </Button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-destructive/30 bg-card px-4 py-3 text-ui-sm text-destructive">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-xl border border-border bg-surface/60 px-4 py-2 text-ui-xs text-foreground-subtle">
          {notice}
        </div>
      ) : null}

      {!breakdown ? (
        <div className="rounded-xl border border-border bg-card px-4 py-8 text-center text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "resourceManager.breakdown.empty" })}
        </div>
      ) : (
        <>
          <div
            data-testid="memory-breakdown-ceiling"
            className="space-y-2 rounded-xl border border-border bg-card px-4 py-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-ui-sm">
              <span className="text-foreground-subtle">
                {intl.formatMessage({ id: "resourceManager.breakdown.softCeiling" })}
              </span>
              <div className="flex items-center gap-2 font-mono tabular-nums">
                <span className="font-medium text-foreground">
                  {formatBytes(breakdown.totalAppBytes)} / {formatBytes(breakdown.softCeilingBytes)}
                </span>
                <SettingsStatusBadge
                  tone={breakdown.overSoftCeiling ? "warning" : "neutral"}
                  shape="pill"
                >
                  {intl.formatMessage({
                    id: breakdown.overSoftCeiling
                      ? "resourceManager.breakdown.overCeiling"
                      : "resourceManager.breakdown.withinCeiling",
                  })}
                </SettingsStatusBadge>
              </div>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface">
              <div
                style={{
                  width: `${clampPercent((breakdown.totalAppBytes / Math.max(1, breakdown.softCeilingBytes)) * 100)}%`,
                }}
                className={
                  breakdown.overSoftCeiling
                    ? "h-full rounded-full bg-warning"
                    : "h-full rounded-full bg-primary"
                }
              />
            </div>
          </div>

          <div className="divide-y divide-border rounded-xl border border-border bg-card">
            {breakdown.stacks
              .filter((row) => row.processCount > 0)
              .map((row) => (
                <div
                  key={row.role}
                  data-testid={`memory-breakdown-role-${row.role}`}
                  className="space-y-1.5 px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-ui-sm">
                    <span className="font-medium text-foreground">
                      {intl.formatMessage({ id: ROLE_LABEL_IDS[row.role] })}
                    </span>
                    <span className="font-mono text-ui-xs tabular-nums text-foreground-subtle">
                      {formatBytes(row.memoryBytes)} ({row.sharePercent.toFixed(1)}%) ·{" "}
                      {intl.formatMessage(
                        { id: "resourceManager.breakdown.processes" },
                        { count: row.processCount },
                      )}
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-surface">
                    <div
                      style={{ width: `${clampPercent(row.sharePercent)}%` }}
                      className="h-full rounded-full bg-primary/75"
                    />
                  </div>
                </div>
              ))}
          </div>

          {breakdown.lspByLanguage.length > 0 ? (
            <div
              data-testid="memory-breakdown-lsp-languages"
              className="space-y-2 rounded-xl border border-border bg-card px-4 py-3"
            >
              <h3 className="text-ui-sm font-medium text-foreground">
                {intl.formatMessage({ id: "resourceManager.breakdown.lspByLanguage" })}
              </h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {breakdown.lspByLanguage.map((lang) => (
                  <div
                    key={lang.language}
                    className="flex items-center justify-between rounded-lg border border-border/60 bg-surface/40 px-3 py-2 text-ui-xs"
                  >
                    <span className="font-medium text-foreground">{lang.language}</span>
                    <span className="font-mono tabular-nums text-foreground-subtle">
                      {formatBytes(lang.memoryBytes)} (×{lang.processCount})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
