import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, RotateCcw } from "lucide-react";
import type {
  ProjectMemoryGovernanceSnapshot,
  ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import {
  SettingsNotice,
  SettingsStatusBadge,
} from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { MemoryRejectedLedgerCard } from "./MemoryRejectedLedgerCard.js";

export function MemoryGovernancePanel({
  governance,
  workspaceHeader,
  memoryObservationEnabled = true,
  onEnableObservation,
  onSelectFile,
  onAddRejected,
  onRemoveRejected,
  onUndoConsolidation,
}: {
  governance: ProjectMemoryGovernanceSnapshot;
  workspaceHeader?: ReactNode;
  memoryObservationEnabled?: boolean;
  onEnableObservation?: () => Promise<void>;
  onSelectFile?: (fileName: string) => void;
  onAddRejected?: (text: string) => Promise<void>;
  onRemoveRejected?: (id: string) => Promise<void>;
  onUndoConsolidation?: () => Promise<ProjectMemoryUndoConsolidationResult | null>;
}) {
  const { intl } = useLCodeIntl();
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoNotice, setUndoNotice] = useState<string | null>(null);

  const { recall } = governance;
  const maxDaily = Math.max(1, ...recall.dailyRecalls7d.map((b) => b.injected));
  const lockedSet = useMemo(() => new Set(governance.lockedFiles), [governance.lockedFiles]);

  const topFiles = useMemo(
    () =>
      Object.entries(recall.perFile)
        .filter(([, counts]) => counts.recalls30d > 0)
        .sort(
          ([nameA, a], [nameB, b]) =>
            b.recalls7d - a.recalls7d || b.recalls30d - a.recalls30d || nameA.localeCompare(nameB),
        )
        .slice(0, 8),
    [recall.perFile],
  );

  const handleUndo = async () => {
    if (!onUndoConsolidation || undoBusy) return;
    setUndoBusy(true);
    setUndoNotice(null);
    try {
      const result = await onUndoConsolidation();
      if (result) {
        setUndoNotice(
          intl.formatMessage(
            { id: "settings.memory.governance.undoResult" },
            { undone: result.undoneCount, skipped: result.skippedCount },
          ),
        );
      }
    } finally {
      setUndoBusy(false);
    }
  };

  return (
    <div data-testid="memory-governance-panel" className="space-y-4">
      {workspaceHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {workspaceHeader}
          <span className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.scopeHint" })}
          </span>
        </div>
      ) : null}

      {!memoryObservationEnabled ? (
        <SettingsNotice
          tone="info"
          title={intl.formatMessage({ id: "settings.memory.observation.pausedTitle" })}
          action={
            onEnableObservation ? (
              <Button
                type="button"
                size="sm"
                data-testid="settings-memory-enable-observation"
                onClick={() => void onEnableObservation()}
              >
                {intl.formatMessage({ id: "settings.memory.observation.enableAction" })}
              </Button>
            ) : undefined
          }
        >
          {intl.formatMessage({ id: "settings.memory.observation.pausedDescription" })}
        </SettingsNotice>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="min-w-0 rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.recall7d" })}
          </div>
          <div className="mt-1 text-ui-lg font-semibold tabular-nums text-foreground">
            {intl.formatMessage(
              { id: "settings.memory.governance.turns" },
              { count: recall.recallTurns7d },
            )}
          </div>
          <div className="mt-0.5 text-ui-xs tabular-nums text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.memory.governance.injected" },
              { count: recall.injectedCount7d },
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.recall30d" })}
          </div>
          <div className="mt-1 text-ui-lg font-semibold tabular-nums text-foreground">
            {intl.formatMessage(
              { id: "settings.memory.governance.turns" },
              { count: recall.recallTurns30d },
            )}
          </div>
          <div className="mt-0.5 text-ui-xs tabular-nums text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.memory.governance.injected" },
              { count: recall.injectedCount30d },
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.kpiVerifyLabel" })}
          </div>
          <div className="mt-1 text-ui-sm font-medium tabular-nums text-foreground">
            {intl.formatMessage(
              { id: "settings.memory.governance.verified" },
              { passed: recall.verifiedPassed7d, failed: recall.verifiedFailed7d },
            )}
          </div>
          <div className="mt-0.5 text-ui-xs tabular-nums text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.memory.governance.feedback" },
              { relevant: recall.feedbackRelevant30d, negative: recall.feedbackNegative30d },
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-card-border bg-card p-3.5">
          <div className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.kpiProtectLabel" })}
          </div>
          <div className="mt-1 text-ui-lg font-semibold tabular-nums text-foreground">
            {intl.formatMessage(
              { id: "settings.memory.governance.kpiProtectedCount" },
              { count: governance.lockedFiles.length },
            )}
          </div>
          <div className="mt-0.5 text-ui-xs tabular-nums text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.memory.governance.kpiRejectedSub" },
              { count: governance.rejected.length },
            )}
          </div>
        </div>
      </div>

      <section
        data-testid="memory-recall-stats"
        className="space-y-3 rounded-xl border border-card-border bg-card p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-ui-base font-medium text-foreground">
                {intl.formatMessage({ id: "settings.memory.governance.title" })}
              </h3>
              {memoryObservationEnabled ? (
                <SettingsStatusBadge tone="success" shape="pill" showDot>
                  {intl.formatMessage({ id: "settings.memory.observation.activeBadge" })}
                </SettingsStatusBadge>
              ) : null}
            </div>
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "settings.memory.governance.chartTitle" })}
            </p>
          </div>
          {onUndoConsolidation ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="memory-undo-consolidation"
              disabled={!governance.lastConsolidation || undoBusy}
              onClick={() => void handleUndo()}
            >
              <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
              {intl.formatMessage({
                id: undoBusy
                  ? "settings.memory.governance.undoPending"
                  : "settings.memory.governance.undoConsolidation",
              })}
            </Button>
          ) : null}
        </div>

        {undoNotice ? (
          <p data-testid="memory-undo-notice" className="text-ui-xs text-foreground-subtle">
            {undoNotice}
          </p>
        ) : governance.lastConsolidation ? (
          <p className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.memory.governance.lastConsolidationMeta" },
              { count: governance.lastConsolidation.operationCount },
            )}
          </p>
        ) : null}

        {recall.recallTurns30d === 0 ? (
          <div className="rounded-lg border border-border/70 bg-surface/45 px-3 py-2.5 text-ui-xs text-foreground-subtle">
            <p className="font-medium text-foreground">
              {intl.formatMessage({ id: "settings.memory.governance.noRecallsYet" })}
            </p>
            <p className="mt-0.5">
              {intl.formatMessage({ id: "settings.memory.governance.chartEmptyHint" })}
            </p>
          </div>
        ) : null}

        <div
          className="grid grid-cols-7 items-end gap-1 pt-1 sm:gap-2"
          title={recall.dailyRecalls7d.map((b) => `${b.day}: ${b.injected}`).join(" | ")}
        >
          {recall.dailyRecalls7d.map((bucket) => {
            const pct =
              bucket.injected > 0
                ? Math.max(16, Math.round((bucket.injected / maxDaily) * 100))
                : 8;
            return (
              <div key={bucket.day} className="flex min-w-0 flex-col items-center gap-1">
                <span className="font-mono text-ui-xs tabular-nums text-foreground-subtle">
                  {bucket.injected}
                </span>
                <div className="flex h-20 w-full items-end rounded-md border border-border/50 bg-surface/60 p-1">
                  <span
                    aria-hidden="true"
                    style={{ height: `${pct}%` }}
                    className={
                      bucket.injected > 0
                        ? "w-full rounded-sm bg-primary/75 transition-all"
                        : "w-full rounded-sm bg-border/60"
                    }
                  />
                </div>
                <span className="truncate font-mono text-ui-xs text-foreground-subtle">
                  {bucket.day.slice(5)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {topFiles.length > 0 ? (
        <section className="overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-surface/35 px-4 py-2.5">
            <h4 className="text-ui-sm font-medium text-foreground">
              {intl.formatMessage({ id: "settings.memory.governance.topFilesTitle" })}
            </h4>
            {onSelectFile ? (
              <span className="text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "settings.memory.governance.topFilesHint" })}
              </span>
            ) : null}
          </div>
          <div className="divide-y divide-border/70">
            {topFiles.map(([fileName, counts]) => (
              <button
                key={fileName}
                type="button"
                data-testid={`memory-top-file-${fileName}`}
                disabled={!onSelectFile}
                onClick={() => onSelectFile?.(fileName)}
                className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-hover/50 disabled:pointer-events-none"
              >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate font-mono text-ui-sm font-medium text-foreground">
                    {fileName}
                  </span>
                  {lockedSet.has(fileName) ? (
                    <SettingsStatusBadge tone="brand" shape="pill">
                      {intl.formatMessage({ id: "settings.memory.governance.lockedBadge" })}
                    </SettingsStatusBadge>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <SettingsStatusBadge
                    tone="neutral"
                    shape="pill"
                    className="font-mono tabular-nums"
                  >
                    {intl.formatMessage(
                      { id: "settings.memory.governance.fileRecallBadge" },
                      { d7: counts.recalls7d, d30: counts.recalls30d },
                    )}
                  </SettingsStatusBadge>
                  {onSelectFile ? (
                    <ChevronRight className="size-3.5 text-foreground-subtle" aria-hidden="true" />
                  ) : null}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <MemoryRejectedLedgerCard
        rejected={governance.rejected}
        onAddRejected={onAddRejected}
        onRemoveRejected={onRemoveRejected}
      />
    </div>
  );
}
