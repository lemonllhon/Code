import { useEffect, useRef, useState } from "react";
import { executionSetRepositoryPlans, type ExecutionSetSnapshot } from "@lcode/shared";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useExecutionSetPreparationDetails } from "@/features/worktree/hooks/useExecutionSetPreparationDetails.js";
import { WorktreeRecoveryActions } from "./WorktreeRecoveryActions.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";

export function ExecutionSetPreparationDetails({ snapshot }: { snapshot: ExecutionSetSnapshot }) {
  const [expanded, setExpanded] = useState(false);
  const state = useExecutionSetPreparationDetails(snapshot, expanded);
  const { intl } = useLCodeIntl();
  const { projectExecutionSetService } = useServices();
  const reconcile = async () => {
    const result = await projectExecutionSetService?.retry({
      ...snapshot.origin,
      executionSetId: snapshot.id,
      operationId: snapshot.requestId,
    });
    state.refresh();
    if (result?.status === "ready")
      useDraftExecutionStore
        .getState()
        .retry(snapshot.origin.workspaceIdentity?.trim() || snapshot.origin.workspacePath);
  };
  const reconciled = useRef("");
  useEffect(() => {
    if (
      !snapshot.recoveryVersion ||
      snapshot.status === "ready" ||
      !state.views.length ||
      !state.views.every((view) => view.binding?.status === "ready")
    )
      return;
    const key = `${snapshot.id}:${snapshot.revision}`;
    if (reconciled.current === key) return;
    reconciled.current = key;
    void reconcile();
  }, [snapshot.id, snapshot.revision, snapshot.status, state.views]);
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
            ? executionSetRepositoryPlans(snapshot).map((repository) => {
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
                        {binding.recovery ? (
                          <WorktreeRecoveryActions
                            binding={binding}
                            agentScope={
                              snapshot.origin.workspaceIdentity?.trim() ||
                              snapshot.origin.workspacePath
                            }
                            onChanged={() => {
                              void reconcile();
                            }}
                          />
                        ) : null}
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
