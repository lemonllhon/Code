import type { WorktreeBinding } from "@lcode/services";
import { useWorktreeCreation } from "@/hooks/useWorktreeCreation.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";

export function WorktreeCreationRecovery({
  binding,
  disabled,
}: {
  binding: WorktreeBinding;
  disabled: boolean;
}) {
  const request = binding.creationRequest!;
  const creation = useWorktreeCreation(
    binding.originalWorkspacePath,
    binding.originalWorkspaceIdentity,
    request,
  );
  const { intl } = useLCodeIntl();
  return (
    <section className="space-y-2" data-testid="worktree-create-recovery">
      <WorktreePreparationCard
        binding={creation.progress.binding ?? binding}
        pending={creation.pending}
        error={creation.error}
        onCancel={() => void creation.cancel()}
      />
      <Button
        disabled={disabled || creation.pending}
        onClick={() => void creation.submit(request, true)}
      >
        {intl.formatMessage({ id: "worktree.flex.retry" })}
      </Button>
    </section>
  );
}
