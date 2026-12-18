import { useState } from "react";
import { RotateCcw, ShieldBan, Trash2 } from "lucide-react";
import type {
  ProjectMemoryGovernanceSnapshot,
  ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { SettingsStatusBadge } from "@/features/settings/shell/SettingsPrimitives.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function MemoryGovernancePanel({
  governance,
  onAddRejected,
  onRemoveRejected,
  onUndoConsolidation,
}: {
  governance: ProjectMemoryGovernanceSnapshot;
  onAddRejected?: (text: string) => Promise<void>;
  onRemoveRejected?: (id: string) => Promise<void>;
  onUndoConsolidation?: () => Promise<ProjectMemoryUndoConsolidationResult | null>;
}) {
  const { intl } = useLCodeIntl();
  const [rejectedDraft, setRejectedDraft] = useState("");
  const [rejectedOpen, setRejectedOpen] = useState(governance.rejected.length > 0);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoNotice, setUndoNotice] = useState<string | null>(null);

  const { recall } = governance;
  const maxDaily = Math.max(1, ...recall.dailyRecalls7d.map((b) => b.injected));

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

  const handleAddRejected = async () => {
    const trimmed = rejectedDraft.trim();
    if (!trimmed || !onAddRejected) return;
    setRejectedDraft("");
    await onAddRejected(trimmed);
    setRejectedOpen(true);
  };

  return (
    <div
      data-testid="memory-governance-panel"
      className="space-y-3 rounded-xl border border-card-border bg-surface/40 px-4 py-3 text-ui-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          {intl.formatMessage({ id: "settings.memory.governance.title" })}
        </span>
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

      <div
        data-testid="memory-recall-stats"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2"
      >
        {recall.recallTurns30d > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-ui-xs">
            <SettingsStatusBadge tone="neutral" shape="pill">
              {intl.formatMessage({ id: "settings.memory.governance.recall7d" })}:{" "}
              {intl.formatMessage(
                { id: "settings.memory.governance.turns" },
                { count: recall.recallTurns7d },
              )}{" "}
              ·{" "}
              {intl.formatMessage(
                { id: "settings.memory.governance.injected" },
                { count: recall.injectedCount7d },
              )}
            </SettingsStatusBadge>
            <SettingsStatusBadge tone="neutral" shape="pill">
              {intl.formatMessage({ id: "settings.memory.governance.recall30d" })}:{" "}
              {intl.formatMessage(
                { id: "settings.memory.governance.turns" },
                { count: recall.recallTurns30d },
              )}{" "}
              ·{" "}
              {intl.formatMessage(
                { id: "settings.memory.governance.injected" },
                { count: recall.injectedCount30d },
              )}
            </SettingsStatusBadge>
            {recall.verifiedPassed7d + recall.verifiedFailed7d > 0 ? (
              <span className="text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.memory.governance.verified" },
                  { passed: recall.verifiedPassed7d, failed: recall.verifiedFailed7d },
                )}
              </span>
            ) : null}
            {recall.feedbackRelevant30d + recall.feedbackNegative30d > 0 ? (
              <span className="text-foreground-subtle">
                {intl.formatMessage(
                  { id: "settings.memory.governance.feedback" },
                  {
                    relevant: recall.feedbackRelevant30d,
                    negative: recall.feedbackNegative30d,
                  },
                )}
              </span>
            ) : null}
          </div>
        ) : (
          <span className="text-ui-xs text-foreground-subtle">
            {intl.formatMessage({ id: "settings.memory.governance.noRecallsYet" })}
          </span>
        )}
        <div
          aria-hidden="true"
          className="flex h-6 items-end gap-1"
          title={recall.dailyRecalls7d.map((b) => `${b.day}: ${b.injected}`).join(" | ")}
        >
          {recall.dailyRecalls7d.map((bucket) => {
            const pct =
              bucket.injected > 0
                ? Math.max(20, Math.round((bucket.injected / maxDaily) * 100))
                : 8;
            return (
              <span
                key={bucket.day}
                style={{ height: `${pct}%` }}
                className={
                  bucket.injected > 0
                    ? "w-1.5 rounded-t bg-primary/70"
                    : "w-1.5 rounded-t bg-border/60"
                }
              />
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <button
          type="button"
          data-testid="memory-rejected-toggle"
          onClick={() => setRejectedOpen((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-ui-xs font-medium text-foreground-subtle hover:text-foreground"
        >
          <ShieldBan className="size-3.5" aria-hidden="true" />
          <span>
            {intl.formatMessage({ id: "settings.memory.governance.rejectedTitle" })} (
            {governance.rejected.length})
          </span>
        </button>

        {rejectedOpen ? (
          <div data-testid="memory-rejected-ledger" className="space-y-2">
            {onAddRejected ? (
              <div className="flex items-center gap-2">
                <Input
                  value={rejectedDraft}
                  onChange={(event) => setRejectedDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleAddRejected();
                    }
                  }}
                  placeholder={intl.formatMessage({
                    id: "settings.memory.governance.rejectedPlaceholder",
                  })}
                  className="h-8 text-ui-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!rejectedDraft.trim()}
                  onClick={() => void handleAddRejected()}
                >
                  {intl.formatMessage({ id: "settings.memory.governance.rejectedAdd" })}
                </Button>
              </div>
            ) : null}

            {governance.rejected.length === 0 ? (
              <p className="text-ui-xs text-foreground-subtle">
                {intl.formatMessage({ id: "settings.memory.governance.rejectedEmpty" })}
              </p>
            ) : (
              <ul className="space-y-1">
                {governance.rejected.map((entry) => (
                  <li
                    key={entry.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-background/50 px-2.5 py-1.5 text-ui-xs"
                  >
                    <span className="min-w-0 flex-1 truncate text-foreground">{entry.text}</span>
                    {onRemoveRejected ? (
                      <button
                        type="button"
                        aria-label={intl.formatMessage({
                          id: "settings.memory.governance.rejectedRemove",
                        })}
                        onClick={() => void onRemoveRejected(entry.id)}
                        className="shrink-0 rounded p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
