import { useState } from "react";
import type { ExecutionSetSnapshot } from "@lcode/shared";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useExecutionSetPreparationDetails } from "@/hooks/useExecutionSetPreparationDetails.js";

export function ExecutionSetPreparationDetails({ snapshot }: { snapshot: ExecutionSetSnapshot }) {
  const [expanded, setExpanded] = useState(false);
  const state = useExecutionSetPreparationDetails(snapshot, expanded);
  const { intl } = useLCodeIntl();
  const text = (id: string) => intl.formatMessage({ id });
  return (
    <div className="min-w-0 space-y-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? (
          <ChevronDownIcon className="size-3" />
        ) : (
          <ChevronRightIcon className="size-3" />
        )}
        {text("worktree.preparation.logs")}
      </Button>
      {expanded ? (
        <div className="min-w-0 space-y-3" data-testid="execution-set-preparation-details">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={state.pending || !state.available}
            onClick={state.refresh}
          >
            {text("worktree.refresh")}
          </Button>
          {state.pending || !state.available ? (
            <p role="status" className="text-ui-sm text-foreground-subtle">
              {text("worktree.preparation.waiting")}
            </p>
          ) : null}
          {state.error ? (
            <p role="alert" className="whitespace-pre-wrap break-words text-ui-sm text-destructive">
              {state.error}
            </p>
          ) : null}
          {state.available && !state.pending && !state.error
            ? snapshot.repositories.map((repository) => {
                const view = state.views.find((item) => item.repositoryId === repository.id);
                const binding = view?.binding;
                return (
                  <section
                    key={repository.id}
                    className="min-w-0 space-y-1 border-t border-border pt-2 text-ui-sm"
                    aria-label={repository.repositoryRoot}
                  >
                    <p className="break-all font-medium">{repository.repositoryRoot}</p>
                    {view?.error ? (
                      <p role="alert" className="whitespace-pre-wrap break-words text-destructive">
                        {view.error}
                      </p>
                    ) : binding ? (
                      <>
                        <p className="break-all font-mono text-foreground-subtle">
                          {binding.checkoutPath}
                        </p>
                        {binding.preparation?.logTruncated ? (
                          <p className="text-foreground-subtle">
                            {text("worktree.preparation.truncated")}
                          </p>
                        ) : null}
                        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-background-alt p-2 font-mono text-ui-sm">
                          {binding.preparation?.log ||
                            binding.error ||
                            text("worktree.preparation.waiting")}
                        </pre>
                      </>
                    ) : (
                      <p className="text-foreground-subtle">
                        {text("worktree.preparation.notCreated")}
                      </p>
                    )}
                  </section>
                );
              })
            : null}
        </div>
      ) : null}
    </div>
  );
}
