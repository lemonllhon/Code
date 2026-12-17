import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import type { SkillDiagnostic, SkillDiagnosticCode } from "@lcode/shared";
import { TooltipButton } from "@/components/controls/TooltipButton.js";

export function formatSkillPublishedAt(timestamp: number | undefined): string | null {
  if (timestamp === undefined) {
    return null;
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toISOString();
}

export function SkillDetailField({
  label,
  value,
  mono = false,
  className = "",
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  className?: string;
}) {
  if (!value) {
    return null;
  }
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="text-ui-base font-medium text-foreground">{label}</div>
      <div
        className={[
          "mt-1 break-words text-ui-base text-foreground-subtle",
          mono ? "break-all font-mono" : "",
        ].join(" ")}
      >
        {value}
      </div>
    </div>
  );
}

export function SkillsDiagnosticsBanner({
  diagnostics,
  open,
  summary,
  expandLabel,
  collapseLabel,
  onToggle,
  renderCodeLabel,
}: {
  diagnostics: readonly SkillDiagnostic[];
  open: boolean;
  summary: string;
  expandLabel: string;
  collapseLabel: string;
  onToggle: () => void;
  renderCodeLabel: (code: SkillDiagnosticCode) => string;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-warning/35 bg-warning/10 text-ui-sm text-foreground">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={open ? collapseLabel : expandLabel}
      >
        {open ? (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
        <span className="flex-1 truncate font-medium">{summary}</span>
      </button>
      {open ? (
        <ul className="space-y-1.5 border-t border-warning/25 px-4 py-2.5">
          {diagnostics.map((diagnostic, index) => (
            <li
              key={`${diagnostic.code}-${diagnostic.path ?? "no-path"}-${index}`}
              className="min-w-0"
            >
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span
                  className={
                    diagnostic.severity === "error"
                      ? "shrink-0 text-ui-xs font-semibold uppercase tracking-wide text-destructive"
                      : "shrink-0 text-ui-xs font-semibold uppercase tracking-wide text-warning"
                  }
                >
                  {diagnostic.severity}
                </span>
                <span className="font-medium text-foreground">
                  {renderCodeLabel(diagnostic.code)}
                </span>
                {diagnostic.skillName ? (
                  <span className="text-foreground-subtle">· {diagnostic.skillName}</span>
                ) : null}
              </div>
              <div className="mt-0.5 break-words text-foreground-subtle">{diagnostic.message}</div>
              {diagnostic.path ? (
                <div className="mt-0.5 break-all font-mono text-ui-xs text-foreground-subtle">
                  {diagnostic.path}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function SkillPathDetailField({
  label,
  path,
  openLabel,
  onOpen,
}: {
  label: string;
  path: string;
  openLabel: string;
  onOpen?: () => void;
}) {
  return (
    <div className="min-w-0 col-span-2">
      <div className="text-ui-base font-medium text-foreground">{label}</div>
      <div className="mt-1">
        {onOpen ? (
          <TooltipButton
            type="button"
            variant="link"
            size="sm"
            aria-label={openLabel}
            hint={openLabel}
            className="inline-flex h-auto max-w-full items-baseline gap-1.5 whitespace-normal break-all px-0 py-0 text-left align-baseline font-mono text-ui-base font-normal text-foreground-subtle underline-offset-2 hover:text-foreground hover:underline"
            onClick={onOpen}
          >
            <span>{path}</span>
            <ExternalLink className="relative top-px size-3 shrink-0" aria-hidden="true" />
          </TooltipButton>
        ) : (
          <div className="break-all font-mono text-ui-base text-foreground-subtle">{path}</div>
        )}
      </div>
    </div>
  );
}
