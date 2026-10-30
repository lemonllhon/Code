import { useEffect, useRef, useState } from "react";
import { useDraftExecutionStore } from "@/store/draftExecutionStore.js";
import { useWorktreePreparation } from "@/hooks/useWorktreePreparation.js";
import { useProjectExecutionPolicy } from "@/hooks/useProjectExecutionPolicy.js";
import { useServices } from "@/hooks/useServices.js";
import { getErrorMessage } from "@/lib/errorMessage.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";
import { GitFailureAction } from "@/git-action-menu/GitFailureAction.js";
import { WorktreeRecoveryActions } from "./WorktreeRecoveryActions.js";
import { Button } from "@/components/ui/button.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";

export function DraftWorktreePreparation({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
}) {
  const scope = workspaceIdentity?.trim() || workspacePath;
  const selection = useDraftExecutionStore((state) => state.drafts[scope]);
  const requestId = selection?.creationEnvelope?.commandId ?? selection?.requestId;
  const state = useWorktreePreparation(
    workspacePath,
    workspaceIdentity,
    requestId,
    undefined,
    Boolean(selection?.requestId),
    selection?.existingBinding?.bindingId,
  );
  const { worktreeService } = useServices();
  const { intl } = useLCodeIntl();
  const { update } = useProjectExecutionPolicy(workspacePath, workspaceIdentity);
  const [intent, setIntent] = useState<"cancel" | "local" | null>(null);
  const [error, setError] = useState<string>();
  const acted = useRef<string | undefined>(undefined);
  const resumed = useRef<string | undefined>(undefined);
  const canResume =
    state.binding?.requestId === requestId && state.binding?.recovery?.decision?.completed === true;
  useEffect(() => {
    if (
      !state.binding?.recovery ||
      !canResume ||
      state.binding.status !== "ready" ||
      !selection?.error ||
      selection.requestId ||
      resumed.current === requestId
    )
      return;
    resumed.current = requestId;
    useDraftExecutionStore.getState().retry(scope);
  }, [state.binding, selection?.error, selection?.requestId, scope, requestId, canResume]);
  useEffect(() => {
    if (!intent || state.binding?.status !== "cancelled" || acted.current === requestId) return;
    acted.current = requestId;
    const finish = async () => {
      try {
        if (intent === "local")
          await update({ projectExecutionPreferences: { [scope]: { executionMode: "local" } } });
        if (
          useDraftExecutionStore.getState().drafts[scope]?.creationEnvelope?.commandId === requestId
        )
          useDraftExecutionStore.getState().reset(scope);
      } catch (reason) {
        setError(getErrorMessage(reason));
        acted.current = undefined;
      } finally {
        setIntent(null);
      }
    };
    void finish();
  }, [intent, state.binding?.status, requestId, update, scope]);
  if (!requestId) return null;
  const cancel = async (kind: "cancel" | "local") => {
    const binding = state.binding;
    if (!binding?.taskId || !worktreeService || intent) return;
    setError(undefined);
    setIntent(kind);
    try {
      const result = await worktreeService.prepare({
        workspacePath,
        workspaceIdentity,
        taskId: binding.taskId,
        requestId: binding.requestId,
        cancel: true,
      });
      state.refresh();
      if (result.status === "ready") {
        setIntent(null);
        throw new Error("Worktree is already ready; its execution location cannot change");
      }
    } catch (reason) {
      setIntent(null);
      setError(getErrorMessage(reason));
    }
  };
  const runtimeError = state.binding?.preparation?.runtimeError;
  return (
    <>
      <WorktreePreparationCard
        binding={state.binding}
        pending={Boolean(selection?.requestId)}
        actionPending={Boolean(intent)}
        error={error ?? state.error ?? (state.binding?.recovery ? undefined : selection?.error)}
        onCancel={() => void cancel("cancel")}
        onLocal={state.binding?.recovery ? undefined : () => void cancel("local")}
        onRetry={
          state.binding?.recovery ? undefined : () => useDraftExecutionStore.getState().retry(scope)
        }
      />
      {state.binding?.recovery ? (
        <WorktreeRecoveryActions binding={state.binding} onChanged={state.refresh} />
      ) : null}
      {state.binding?.status === "ready" &&
      selection?.error &&
      !selection.requestId &&
      (!canResume || resumed.current === requestId) ? (
        <div className="space-y-2 text-ui-sm">
          <p role="alert">
            {intl.formatMessage({ id: "worktree.recovery.sessionNeedsAttention" })}:{" "}
            {selection.error}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => useDraftExecutionStore.getState().retry(scope)}
          >
            {intl.formatMessage({ id: "worktree.recovery.retrySession" })}
          </Button>
        </div>
      ) : null}
      {runtimeError && !state.binding?.recovery ? (
        <GitFailureAction
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          disabled={Boolean(intent)}
          context={{
            phase: "runtime-environment",
            workspacePath: state.binding?.checkoutPath ?? workspacePath,
            workspaceIdentity,
            operationId: requestId,
            sourceBranch: state.binding?.branch,
            error: runtimeError.message,
            environmentError: runtimeError,
          }}
        />
      ) : null}
    </>
  );
}
