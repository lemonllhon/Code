import { useState } from "react";
import { ShieldBan, Trash2 } from "lucide-react";
import type { ProjectMemoryGovernanceSnapshot } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";

export function MemoryRejectedLedgerCard({
  rejected,
  onAddRejected,
  onRemoveRejected,
}: {
  rejected: ProjectMemoryGovernanceSnapshot["rejected"];
  onAddRejected?: (text: string) => Promise<void>;
  onRemoveRejected?: (id: string) => Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const [rejectedDraft, setRejectedDraft] = useState("");
  const [rejectedOpen, setRejectedOpen] = useState(true);

  const handleAddRejected = async () => {
    const trimmed = rejectedDraft.trim();
    if (!trimmed || !onAddRejected) return;
    setRejectedDraft("");
    await onAddRejected(trimmed);
    setRejectedOpen(true);
  };

  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-card p-4">
      <div className="space-y-1">
        <button
          type="button"
          data-testid="memory-rejected-toggle"
          aria-expanded={rejectedOpen}
          onClick={() => setRejectedOpen((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-ui-sm font-medium text-foreground hover:text-foreground-subtle"
        >
          <ShieldBan className="size-4 text-foreground-subtle" aria-hidden="true" />
          <span>
            {intl.formatMessage({ id: "settings.memory.governance.rejectedTitle" })} (
            {rejected.length})
          </span>
        </button>
        <p className="text-ui-xs text-foreground-subtle">
          {intl.formatMessage({ id: "settings.memory.governance.rejectedHint" })}
        </p>
      </div>

      {rejectedOpen ? (
        <div data-testid="memory-rejected-ledger" className="space-y-2.5">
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
                className="h-8 text-ui-sm"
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

          {rejected.length === 0 ? (
            <p className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage({ id: "settings.memory.governance.rejectedEmpty" })}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {rejected.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-surface/50 px-3 py-2 text-ui-sm"
                >
                  <span className="min-w-0 flex-1 break-words text-foreground">{entry.text}</span>
                  {onRemoveRejected ? (
                    <button
                      type="button"
                      aria-label={intl.formatMessage({
                        id: "settings.memory.governance.rejectedRemove",
                      })}
                      onClick={() => void onRemoveRejected(entry.id)}
                      className="shrink-0 rounded-md p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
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
    </section>
  );
}
