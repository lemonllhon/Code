import { useState } from "react";
import type { WorktreeBinding } from "@lcode/services";
import { Button } from "@/components/ui/button.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { useWorktreeCreation } from "@/features/worktree/hooks/useWorktreeCreation.js";
import { useWorktreePreparation } from "@/features/worktree/hooks/useWorktreePreparation.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useServices } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";
import { WorktreeRecoveryActions } from "./WorktreeRecoveryActions.js";

export function WorktreeCreationRecovery({
  binding,
  disabled,
  onSettled,
}: {
  binding: WorktreeBinding;
  disabled: boolean;
  onSettled?: () => void;
}) {
  const { worktreeService } = useServices();
  const { intl } = useLCodeIntl();
  const sidebarText = useSidebarText();
  const request = binding.creationRequest;
  const creation = useWorktreeCreation(
    binding.originalWorkspacePath,
    binding.originalWorkspaceIdentity,
    request,
  );
  const [resumePending, setResumePending] = useState(false);
  const [resumeError, setResumeError] = useState<string>();
  const directProgress = useWorktreePreparation(
    binding.originalWorkspacePath,
    binding.originalWorkspaceIdentity,
    request ? undefined : binding.requestId,
    request ? undefined : binding.taskId,
    resumePending,
    request ? undefined : binding.id,
  );
  const progress = request ? creation.progress : directProgress;
  const current = progress.binding ?? binding;
  const pending = creation.pending || resumePending;
  const error = resumeError ?? creation.error;
  // 原因：携带 recoveryVersion 的绑定在取消或无决策失败时也存在 recovery 对象（但无 issue），
  // 原先仅按 Boolean(recovery) 渲染 WorktreeRecoveryActions 会返回 null 并隐藏继续/重试按钮。
  const hasRecoveryDecision =
    Boolean(current.recovery?.issue) &&
    current.recovery?.environmentStatus !== "ready" &&
    ["failed", "preparing"].includes(current.status);

  const handleResumeOrRetry = async () => {
    if (pending || disabled) return;
    if (
      request &&
      (current.status === "failed" || typeof worktreeService?.resumePreparation !== "function")
    ) {
      await creation.submit(request, true);
      onSettled?.();
      return;
    }
    if (!worktreeService?.resumePreparation) return;
    setResumePending(true);
    setResumeError(undefined);
    try {
      await worktreeService.resumePreparation({
        workspacePath: binding.originalWorkspacePath,
        ...(binding.originalWorkspaceIdentity
          ? { workspaceIdentity: binding.originalWorkspaceIdentity }
          : {}),
        bindingId: binding.id,
      });
      useWorktreeLifecycleStore
        .getState()
        .invalidate(binding.originalWorkspacePath, binding.originalWorkspaceIdentity);
      progress.refresh();
      onSettled?.();
    } catch (reason) {
      useWorktreeLifecycleStore
        .getState()
        .invalidate(binding.originalWorkspacePath, binding.originalWorkspaceIdentity);
      setResumeError(getErrorMessage(reason));
    } finally {
      setResumePending(false);
    }
  };

  const handleCancel = async () => {
    if (request) {
      await creation.cancel();
      onSettled?.();
      return;
    }
    if (!worktreeService || !binding.taskId) return;
    try {
      await worktreeService.prepare({
        workspacePath: binding.originalWorkspacePath,
        ...(binding.originalWorkspaceIdentity
          ? { workspaceIdentity: binding.originalWorkspaceIdentity }
          : {}),
        taskId: binding.taskId,
        requestId: binding.requestId,
        cancel: true,
      });
      useWorktreeLifecycleStore
        .getState()
        .invalidate(binding.originalWorkspacePath, binding.originalWorkspaceIdentity);
      progress.refresh();
      onSettled?.();
    } catch (reason) {
      setResumeError(getErrorMessage(reason));
    }
  };

  return (
    <section className="space-y-2" data-testid="worktree-create-recovery">
      <WorktreePreparationCard
        binding={current}
        pending={pending}
        error={error}
        managementMode
        onCancel={() => void handleCancel()}
      />
      {hasRecoveryDecision ? (
        <WorktreeRecoveryActions
          binding={current}
          onChanged={() => {
            progress.refresh();
            onSettled?.();
          }}
        />
      ) : ["cancelled", "failed"].includes(current.status) ? (
        <Button disabled={disabled || pending} onClick={() => void handleResumeOrRetry()}>
          {current.status === "cancelled"
            ? sidebarText("resumeWorktreePreparation")
            : intl.formatMessage({ id: "worktree.flex.retry" })}
        </Button>
      ) : null}
    </section>
  );
}
