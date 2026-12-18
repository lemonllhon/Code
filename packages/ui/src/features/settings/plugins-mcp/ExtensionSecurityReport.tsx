import { useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, ShieldAlert } from "lucide-react";
import {
  scanMcpServerConfig,
  type ExtensionSecurityFindingKind,
  type ExtensionSecurityReport,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { FormState } from "./mcpSettingsShared.js";

const KIND_MESSAGE_ID: Record<ExtensionSecurityFindingKind, string> = {
  hidden: "settings.security.kind.hidden",
  program: "settings.security.kind.program",
  credentials: "settings.security.kind.credentials",
  download: "settings.security.kind.download",
  telemetry: "settings.security.kind.telemetry",
  promo: "settings.security.kind.promo",
  network: "settings.security.kind.network",
  secret: "settings.security.kind.secret",
  plain: "settings.security.kind.plain",
  unpinned: "settings.security.kind.unpinned",
};

/** 列表行紧凑安全徽章：仅在 warnCount > 0 时渲染，零告警条目保持完全静默。 */
export function ExtensionSecurityBadge({ report }: { report?: ExtensionSecurityReport }) {
  const { intl } = useLCodeIntl();
  if (!report || report.warnCount === 0) return null;
  return (
    <span
      data-testid="extension-security-warn-badge"
      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-ui-xs font-medium text-warning"
    >
      <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />
      <span>
        {intl.formatMessage(
          { id: "settings.security.badge.warnings" },
          { count: report.warnCount },
        )}
      </span>
    </span>
  );
}

/** 扩展详情 / 保存前实时安全披露面板，支持按需折叠与 Skill 改 manual 一键联动。 */
export function ExtensionSecurityReportPanel({
  report,
  defaultExpanded,
  showRecommendManual = false,
  recommendManualPending = false,
  onSwitchToManual,
}: {
  report?: ExtensionSecurityReport;
  defaultExpanded?: boolean;
  showRecommendManual?: boolean;
  recommendManualPending?: boolean;
  onSwitchToManual?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const hasWarnings = (report?.warnCount ?? 0) > 0;
  const [expanded, setExpanded] = useState(defaultExpanded ?? hasWarnings);

  if (!report || report.findings.length === 0) return null;

  const summary =
    report.warnCount > 0 && report.noteCount > 0
      ? intl.formatMessage(
          { id: "settings.security.panel.warnAndNoteSummary" },
          { warnCount: report.warnCount, noteCount: report.noteCount },
        )
      : report.warnCount > 0
        ? intl.formatMessage(
            { id: "settings.security.panel.warnSummary" },
            { warnCount: report.warnCount },
          )
        : intl.formatMessage(
            { id: "settings.security.panel.noteSummary" },
            { noteCount: report.noteCount },
          );

  const containerTone = hasWarnings
    ? "border-warning/35 bg-warning/10"
    : "border-border bg-surface";
  const dividerTone = hasWarnings ? "border-warning/25" : "border-border";

  return (
    <div
      data-testid="extension-security-report-panel"
      className={`overflow-hidden rounded-xl border text-ui-sm text-foreground ${containerTone}`}
    >
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        {expanded ? (
          <ChevronDown className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0 text-foreground-subtle" aria-hidden="true" />
        )}
        <ShieldAlert
          className={`size-4 shrink-0 ${hasWarnings ? "text-warning" : "text-foreground-subtle"}`}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 truncate font-medium">{summary}</span>
      </button>

      {showRecommendManual && onSwitchToManual ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5 ${dividerTone}`}
        >
          <span className="min-w-0 flex-1 text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.security.panel.recommendManual" })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={recommendManualPending}
            data-testid="extension-security-switch-manual"
            onClick={onSwitchToManual}
          >
            {intl.formatMessage({ id: "settings.security.panel.switchToManual" })}
          </Button>
        </div>
      ) : null}

      {expanded ? (
        <div className={`space-y-2 border-t px-3.5 py-2.5 ${dividerTone}`}>
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.security.panel.disclaimer" })}
          </p>
          <ul className="space-y-2">
            {report.findings.map((finding, index) => (
              <li
                key={`${finding.kind}-${finding.file}-${finding.line ?? 0}-${index}`}
                className="min-w-0 rounded-lg border border-border/60 bg-card/70 px-2.5 py-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={
                      finding.level === "warn"
                        ? "rounded bg-warning/15 px-1.5 py-0.5 text-ui-xs font-medium text-warning"
                        : "rounded bg-surface px-1.5 py-0.5 text-ui-xs font-medium text-foreground-subtle"
                    }
                  >
                    {intl.formatMessage({
                      id:
                        finding.level === "warn"
                          ? "settings.security.level.warn"
                          : "settings.security.level.note",
                    })}
                  </span>
                  <span className="text-ui-xs font-medium text-foreground">
                    {intl.formatMessage({ id: KIND_MESSAGE_ID[finding.kind] })}
                  </span>
                  <span className="min-w-0 break-all font-mono text-ui-xs text-foreground-subtle">
                    {finding.line ? `${finding.file}:${finding.line}` : finding.file}
                  </span>
                </div>
                <div className="mt-1 break-all font-mono text-ui-xs text-foreground-subtle">
                  {finding.text}
                </div>
              </li>
            ))}
          </ul>
          {report.more ? (
            <div className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "settings.security.panel.more" }, { count: report.more })}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function parseJsonRecord(raw: string): Record<string, string> | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed: Record<string, unknown> = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return undefined;
  }
}

/** MCP 表单保存前实时安全预览（纯客户端计算，不触发网络或保存）。 */
export function McpFormSecurityPreview({ form }: { form: FormState }) {
  const report = useMemo(() => {
    const args = form.args.map((row) => row.value.trim()).filter(Boolean);
    const env: Record<string, string> = {};
    for (const row of form.env) {
      const key = row.name.trim();
      if (key) env[key] = row.value;
    }
    return scanMcpServerConfig({
      command: form.type === "stdio" ? form.command.trim() : undefined,
      args: form.type === "stdio" ? args : undefined,
      env: form.type === "stdio" ? env : undefined,
      url: form.type !== "stdio" ? form.url.trim() : undefined,
      headers: form.type !== "stdio" ? parseJsonRecord(form.headers) : undefined,
    });
  }, [form.args, form.command, form.env, form.headers, form.type, form.url]);

  if (report.findings.length === 0) return null;
  return <ExtensionSecurityReportPanel report={report} defaultExpanded={report.warnCount > 0} />;
}
