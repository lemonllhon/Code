import { useState } from "react";
import type { WorktreeExecutionBinding, WorktreeResolvePreparation } from "@lcode/shared";
import { useServices } from "@/shared/hooks/useServices.js";
import { usePreparationRepairStore } from "@/features/worktree/store/preparationRepairStore.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { Disclosure } from "@/components/ui/disclosure.js";
import { Textarea } from "@/components/ui/textarea.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";

export function WorktreeRecoveryActions({
  binding,
  agentScope,
  onChanged,
}: {
  binding: WorktreeExecutionBinding;
  agentScope?: string;
  onChanged?: (binding?: WorktreeExecutionBinding) => void;
}) {
  const { worktreeService } = useServices();
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `worktree.recovery.${key}` });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [instructions, setInstructions] = useState("");
  const [commands, setCommands] = useState("");
  const scope =
    agentScope ?? (binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath);
  const executor = usePreparationRepairStore((state) => state.executors[scope]);
  const recovery = binding.recovery;
  if (
    !recovery?.issue ||
    recovery.environmentStatus === "ready" ||
    !["failed", "preparing"].includes(binding.status)
  )
    return null;
  const run = async (action: WorktreeResolvePreparation["action"]) => {
    if (!worktreeService || pending) return;
    setPending(true);
    setError(undefined);
    try {
      if (action === "repair" && recovery.environmentStatus === "repairing") {
        if (!executor) throw new Error(text("unavailable"));
        await executor.run(binding);
        return;
      }
      const result = await worktreeService.resolvePreparation({
        workspacePath: binding.originalWorkspacePath,
        workspaceIdentity: binding.originalWorkspaceIdentity,
        bindingId: binding.id,
        issueRevision: recovery.issueRevision,
        expectedDecisionId: recovery.decision?.id,
        decisionId:
          recovery.environmentStatus === "repairing" ? recovery.decision!.id : crypto.randomUUID(),
        action,
        ...(action === "repairFailed" && recovery.decision?.sessionId
          ? { repairSessionId: recovery.decision.sessionId }
          : {}),
        ...(instructions.trim() && action !== "repairFailed"
          ? { instructions: instructions.trim() }
          : {}),
        ...(action === "retry" && commands.trim()
          ? {
              setupCommands: commands
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean),
            }
          : {}),
      });
      onChanged?.(result);
      if (action === "repair") {
        if (!executor) throw new Error(text("unavailable"));
        await executor.run(result);
      }
    } catch (reason) {
      setError(getErrorMessage(reason));
    } finally {
      useWorktreeLifecycleStore
        .getState()
        .invalidate(binding.originalWorkspacePath, binding.originalWorkspaceIdentity);
      onChanged?.();
      setPending(false);
    }
  };
  const active = ["repairing", "verifying", "preparing"].includes(recovery.environmentStatus);
  return (
    <div
      className="mt-2 min-w-0 space-y-2 border-t border-border pt-2 text-ui-sm"
      data-testid="worktree-recovery-actions"
    >
      <p role="status">
        {text(binding.creationReceipt ? "createdNeedsDecision" : "checkoutNeedsDecision")}
      </p>
      <p className="text-foreground-subtle">
        {text(binding.environmentPolicy === "managed" ? "managed" : "local")}
      </p>
      <div className="flex flex-wrap gap-1">
        <Button
          size="sm"
          disabled={
            pending ||
            !executor ||
            !binding.creationReceipt ||
            (active && recovery.environmentStatus !== "repairing")
          }
          onClick={() => void run("repair")}
        >
          {text(active ? "viewRepair" : "repair")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending || active}
          onClick={() => void run("retry")}
        >
          {text("retry")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || active}
          onClick={() => void run("defer")}
        >
          {text("defer")}
        </Button>
        {recovery.environmentStatus === "repairing" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void run("repairFailed")}
          >
            {text("chooseAgain")}
          </Button>
        ) : null}
      </div>
      {!active ? (
        <Disclosure label={text("custom")} keepMounted>
          <div className="mt-2 space-y-2">
            <Textarea
              aria-label={text("instructions")}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder={text("instructions")}
            />
            <Textarea
              aria-label={text("commands")}
              value={commands}
              onChange={(event) => setCommands(event.target.value)}
              placeholder={text("commands")}
            />
            {binding.environmentPolicy !== "managed" && binding.creationReceipt ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void run("continueLocal")}
              >
                {text("continueLocal")}
              </Button>
            ) : null}
          </div>
        </Disclosure>
      ) : null}
      {error ? (
        <p role="alert" className="break-words text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
