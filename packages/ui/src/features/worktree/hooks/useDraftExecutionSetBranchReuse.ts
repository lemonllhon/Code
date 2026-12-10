import { useEffect, useMemo, useRef } from "react";
import {
  executionSetRepositoryPlans,
  executionSetRepositoryViewsSchema,
  isSameLocalProjectPath,
  type ExecutionSetSnapshot,
  type GitLocalBranch,
} from "@lcode/shared";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { useServices } from "@/shared/hooks/useServices.js";
import type { CollaborationRepositorySource } from "./useWorktreeCapabilities.js";

export function useDraftExecutionSetBranchReuse(
  draftScope: string,
  readySets: readonly ExecutionSetSnapshot[],
) {
  const { projectExecutionSetService } = useServices();
  const { intl } = useLCodeIntl();
  const owner = useMemo(
    () => ({ draftScope, projectExecutionSetService }),
    [draftScope, projectExecutionSetService],
  );
  const live = useRef<typeof owner | null>(owner);
  const ready = useRef(readySets);
  live.current = owner;
  ready.current = readySets;
  useEffect(() => {
    live.current = owner;
    return () => {
      if (live.current === owner) live.current = null;
    };
  }, [owner]);

  async function reuseSet(
    repository: CollaborationRepositorySource,
    branch: GitLocalBranch,
    signal: AbortSignal,
  ) {
    const path = branch.checkedOutPath;
    if (!projectExecutionSetService || !path || branch.isCurrent || signal.aborted) return false;
    const store = useDraftExecutionStore.getState();
    const previous = store.drafts[draftScope];
    if (previous?.frozen || previous?.requestId) return false;
    const candidates = ready.current.filter((snapshot) =>
      executionSetRepositoryPlans(snapshot).some(
        (plan) =>
          isSameLocalProjectPath(plan.repositoryRoot, repository.workspacePath) &&
          plan.memberIds.some((memberId) => repository.memberIds.includes(memberId)),
      ),
    );
    const matches: ExecutionSetSnapshot[] = [];
    for (const candidate of candidates) {
      if (signal.aborted || live.current !== owner) return false;
      const views = executionSetRepositoryViewsSchema.parse(
        await projectExecutionSetService.bindings({
          workspacePath: candidate.origin.workspacePath,
          workspaceIdentity: candidate.origin.workspaceIdentity,
          executionSetId: candidate.id,
        }),
      );
      const plans = executionSetRepositoryPlans(candidate);
      const readyPlan = (plan: (typeof plans)[number]) =>
        views.find(
          (view) =>
            view.repositoryId === plan.id &&
            view.binding?.id === plan.bindingId &&
            view.binding?.status === "ready",
        )?.binding;
      if (
        plans.every(readyPlan) &&
        plans.some((plan) => {
          const binding = readyPlan(plan);
          return (
            binding?.branch === branch.name &&
            isSameLocalProjectPath(binding.checkoutPath, path) &&
            isSameLocalProjectPath(plan.repositoryRoot, repository.workspacePath) &&
            plan.memberIds.some((memberId) => repository.memberIds.includes(memberId))
          );
        })
      ) {
        matches.push(candidate);
      }
    }
    // 工作集事件、切换项目和其它草稿操作都可能发生在绑定查询期间。
    if (
      signal.aborted ||
      live.current !== owner ||
      useDraftExecutionStore.getState().drafts[draftScope] !== previous ||
      ready.current.length !== readySets.length ||
      !readySets.every((snapshot) =>
        ready.current.some(
          (next) => next.id === snapshot.id && next.revision === snapshot.revision,
        ),
      )
    )
      return false;
    if (matches.length > 1)
      throw new Error(intl.formatMessage({ id: "worktree.flex.reuseExecutionSetAmbiguous" }));
    const [selected] = matches;
    if (!selected) return false;
    store.choose(draftScope, {
      executionSetId: selected.id,
      reuseExecutionSetBase: { workspacePath: repository.workspacePath, branchName: branch.name },
    });
    return true;
  }
  return reuseSet;
}
