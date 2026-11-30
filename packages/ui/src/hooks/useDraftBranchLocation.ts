import { worktreeBranchNameSchema, type GitLocalBranch } from "@lcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { useDraftExecutionStore } from "@/store/draftExecutionStore.js";
import type { useDraftExecutionResolution } from "./useDraftExecutionResolution.js";

export function useDraftBranchLocation(
  { draftScope, capability, worktreeSupported }: ReturnType<typeof useDraftExecutionResolution>,
  workspaceKey: string,
  sourceBranch: string | null | undefined,
  selectOccupiedBranch: (branch: GitLocalBranch) => Promise<boolean>,
) {
  const { intl } = useLCodeIntl();
  const choose = useDraftExecutionStore((store) => store.choose);
  const currentDraft = () => useDraftExecutionStore.getState().drafts[draftScope];
  const isFrozen = () => Boolean(currentDraft()?.requestId || currentDraft()?.frozen);
  const applyChoice = (mode: "local" | "worktree", executionSetId?: string) => {
    choose(draftScope, {
      mode,
      executionSetId,
      newWorktree: false,
      existingBinding: undefined,
      worktreeLabel: undefined,
      baseRef: undefined,
      baseRefs: undefined,
      branchName: undefined,
      branchNames: undefined,
    });
  };
  const chooseIsolatedBranch = (baseRef?: string, branchName?: string) => {
    if (isFrozen()) return false;
    const repositoryScope = capability.capabilities?.repositoryRoot;
    const repository = capability.repositories?.find(
      (item) =>
        (item.workspaceIdentity?.trim() || item.workspacePath) === workspaceKey ||
        (repositoryScope && item.workspacePath === repositoryScope),
    );
    if (!worktreeSupported || (capability.collaboration && !repository)) {
      const message =
        capability.error ??
        intl.formatMessage({
          id: capability.loading ? "worktree.priority.loading" : "worktree.unavailable",
        });
      toast(message);
      return false;
    }
    const memberValues = (value?: string) =>
      value && repository
        ? Object.fromEntries(repository.memberIds.map((memberId) => [memberId, value]))
        : undefined;
    // 在首发创建独立 checkout 前保留基线和名称，不对其它会话共享的目录执行 git switch。
    choose(draftScope, {
      mode: "worktree",
      newWorktree: true,
      existingBinding: undefined,
      executionSetId: undefined,
      worktreeLabel: undefined,
      baseRef: capability.collaboration ? undefined : baseRef,
      branchName: capability.collaboration ? undefined : branchName,
      baseRefs: capability.collaboration ? memberValues(baseRef) : undefined,
      branchNames: capability.collaboration ? memberValues(branchName) : undefined,
    });
    return true;
  };
  const select = async (branch: GitLocalBranch) => {
    if (isFrozen()) return;
    if (branch.isCurrent) {
      if (currentDraft()?.existingBinding) applyChoice("local");
    } else if (branch.checkedOutPath) {
      if (!(await selectOccupiedBranch(branch))) {
        toast(intl.formatMessage({ id: "git.branchSwitcher.error.branchInOtherWorktree" }));
      }
    } else {
      chooseIsolatedBranch(branch.name);
    }
  };
  const create = (branchName: string) => {
    if (!worktreeBranchNameSchema.safeParse(branchName).success) {
      toast(intl.formatMessage({ id: "worktree.flex.branchInvalid" }));
      return false;
    }
    return chooseIsolatedBranch(sourceBranch ?? undefined, branchName);
  };
  return { applyChoice, chooseIsolatedBranch, select, create };
}
