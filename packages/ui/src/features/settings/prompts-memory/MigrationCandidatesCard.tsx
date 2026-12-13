import { Check, Download, History, Loader2 } from "lucide-react";
import type {
  LCodeImportSessionsResult,
  LCodeImportableSessionCandidate,
  LCodeImportedSessionSkippedItem,
} from "@lcode/shared";
import type { SessionMigrationSupportState } from "@/features/settings/prompts-memory/hooks/useSessionMigration.js";
import { Badge } from "@/components/ui/badge.js";
import { Button } from "@/components/ui/button.js";
import {
  SettingsEmptyState,
  SettingsNotice,
  SettingsStatusBadge,
  SettingsSurfaceCard,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { cn } from "@/shared/lib/utils.js";

function getKnownReasonLabel(
  intl: ReturnType<typeof useLCodeIntl>["intl"],
  reason: string,
): string {
  if (reason === "session_not_found_or_workspace_mismatch") {
    return intl.formatMessage({
      id: "settings.migration.reason.session_not_found_or_workspace_mismatch",
    });
  }
  if (reason === "workspace_path_missing")
    return intl.formatMessage({ id: "settings.migration.reason.workspace_path_missing" });

  return reason;
}

function ImportIssuesList({
  title,
  items,
}: {
  title: string;
  items: LCodeImportedSessionSkippedItem[];
}) {
  const { intl } = useLCodeIntl();

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2">
      <div className="text-ui-base font-medium text-foreground">{title}</div>
      <div className="space-y-2">
        {items.map((item) => (
          <div
            key={`${item.provider}-${item.sessionId}-${item.reason}`}
            className="rounded-lg border border-border/80 bg-surface/45 px-3 py-2"
          >
            <div className="font-mono text-ui-sm font-medium text-foreground">{item.sessionId}</div>
            {item.workspacePath ? (
              <div className="mt-1 text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "settings.migration.workspacePathLabel" })}
              </div>
            ) : null}
            {item.workspacePath ? (
              <div className="break-all font-mono text-ui-xs text-foreground-subtlest">
                {item.workspacePath}
              </div>
            ) : null}
            <div className="mt-1 text-ui-sm text-foreground-subtle">
              {getKnownReasonLabel(intl, item.reason)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function MigrationCandidatesCard({
  supportState,
  candidates,
  selectedSessionIds,
  selectedCount,
  importError,
  lastImportResult,
  isImporting,
  isScanning = false,
  dateTimeFormatter,
  onToggleSelection,
  onSelectAll,
  onClearSelection,
  onImportSelected,
}: {
  supportState: SessionMigrationSupportState;
  candidates: LCodeImportableSessionCandidate[];
  selectedSessionIds: string[];
  selectedCount: number;
  importError: string | null;
  lastImportResult: LCodeImportSessionsResult | null;
  isImporting: boolean;
  isScanning?: boolean;
  dateTimeFormatter: Intl.DateTimeFormat;
  onToggleSelection: (sessionId: string) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onImportSelected: () => void;
}) {
  const { intl } = useLCodeIntl();

  return (
    <SettingsSurfaceCard
      icon={<History />}
      title={intl.formatMessage({ id: "settings.migration.candidatesTitle" })}
      description={intl.formatMessage({ id: "settings.migration.candidatesDescription" })}
      badge={
        <>
          <SettingsStatusBadge tone="neutral">
            {intl.formatMessage(
              { id: "settings.migration.candidatesCount" },
              { count: String(candidates.length) },
            )}
          </SettingsStatusBadge>
          <SettingsStatusBadge tone={selectedCount > 0 ? "brand" : "neutral"}>
            {intl.formatMessage(
              { id: "settings.migration.selectedCount" },
              { count: String(selectedCount) },
            )}
          </SettingsStatusBadge>
        </>
      }
      action={
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              !supportState.supported || candidates.length === 0 || isImporting || isScanning
            }
            onClick={onSelectAll}
          >
            {intl.formatMessage({ id: "settings.migration.selectAll" })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={selectedCount === 0 || isImporting || isScanning}
            onClick={onClearSelection}
          >
            {intl.formatMessage({ id: "settings.migration.clearSelection" })}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!supportState.supported || selectedCount === 0 || isImporting || isScanning}
            onClick={onImportSelected}
          >
            {isImporting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Download className="size-3.5" />
            )}
            {intl.formatMessage({ id: "settings.migration.importSelected" })}
          </Button>
        </>
      }
      contentClassName="space-y-4"
    >
      {importError ? (
        <SettingsNotice
          tone="destructive"
          surface="inset"
          role="alert"
          title={intl.formatMessage({ id: "settings.migration.importFailedTitle" })}
        >
          {intl.formatMessage(
            { id: "settings.migration.importFailedDescription" },
            { error: importError },
          )}
        </SettingsNotice>
      ) : null}

      {lastImportResult ? (
        <SettingsNotice
          tone="success"
          surface="inset"
          role="status"
          title={intl.formatMessage({ id: "settings.migration.resultTitle" })}
        >
          {intl.formatMessage(
            { id: "settings.migration.resultSummary" },
            {
              imported: String(lastImportResult.imported.length),
              skipped: String(lastImportResult.skipped.length),
              failed: String(lastImportResult.failed.length),
            },
          )}
        </SettingsNotice>
      ) : null}

      {candidates.length === 0 ? (
        <SettingsEmptyState
          surface="inset"
          icon={<History />}
          title={intl.formatMessage({ id: "settings.migration.emptyTitle" })}
          description={intl.formatMessage({ id: "settings.migration.emptyDescription" })}
        />
      ) : (
        <div className="space-y-2">
          {candidates.map((candidate) => {
            const isSelected = selectedSessionIds.includes(candidate.sessionId);

            return (
              <button
                key={candidate.sessionId}
                type="button"
                disabled={isImporting || isScanning}
                aria-pressed={isSelected}
                className={cn(
                  "w-full rounded-lg border px-3.5 py-3 text-left transition-colors",
                  isSelected
                    ? "border-border-hover bg-selected"
                    : "border-border/80 bg-surface/40 hover:bg-hover/50",
                )}
                onClick={() => onToggleSelection(candidate.sessionId)}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors",
                      isSelected
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-input-border bg-input text-transparent",
                    )}
                  >
                    <Check className="size-3.5" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1 text-ui-base font-medium text-foreground">
                        <span className="line-clamp-1 break-all">
                          {candidate.previewTitle || candidate.sessionId}
                        </span>
                      </div>
                      <Badge variant="outline" className="font-mono">
                        {candidate.sessionId.slice(0, 8)}
                      </Badge>
                      {candidate.sourceProject ? (
                        <Badge variant="outline">{candidate.sourceProject.name}</Badge>
                      ) : null}
                    </div>
                    <div className="grid grid-cols-1 items-center gap-2 text-ui-sm text-foreground-subtle sm:grid-cols-[minmax(0,1fr)_auto]">
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-mono text-ui-xs text-foreground-subtle">
                          {candidate.sessionId}
                        </div>
                        <div className="text-ui-xs text-foreground-subtle">
                          {intl.formatMessage({ id: "settings.migration.workspacePathLabel" })}
                        </div>
                        <div className="break-all font-mono text-ui-xs text-foreground-subtlest">
                          {candidate.workspacePath}
                        </div>
                        <div className="line-clamp-1 break-all font-mono text-ui-xs text-foreground-subtlest">
                          {candidate.sourcePath}
                        </div>
                      </div>
                      <div className="text-ui-xs text-foreground-subtle sm:text-right">
                        {intl.formatMessage(
                          { id: "settings.migration.updatedAt" },
                          { time: dateTimeFormatter.format(candidate.updatedAt) },
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {lastImportResult ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ImportIssuesList
            title={intl.formatMessage({ id: "settings.migration.skippedTitle" })}
            items={lastImportResult.skipped}
          />
          <ImportIssuesList
            title={intl.formatMessage({ id: "settings.migration.failedTitle" })}
            items={lastImportResult.failed}
          />
        </div>
      ) : null}
    </SettingsSurfaceCard>
  );
}
