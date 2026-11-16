import { useEffect, useMemo, useRef } from "react";
import type { GitLocalBranch } from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import { useDraftExecutionStore } from "@/store/draftExecutionStore.js";
import { useServices } from "./useServices.js";

export function useDraftWorktreeSelection(workspacePath: string, workspaceIdentity?: string) {
  const { worktreeService } = useServices();
  const scope = workspaceIdentity?.trim() || workspacePath;
  const context = useMemo(
    () => ({ scope, workspacePath, worktreeService }),
    [scope, workspacePath, worktreeService],
  );
  const current = useRef<typeof context | null>(context);
  current.current = context;
  useEffect(() => {
    current.current = context;
    return () => {
      if (current.current === context) current.current = null;
    };
  }, [context]);
  const selectable = (binding: WorktreeBinding) =>
    binding.status === "ready" &&
    binding.ownerRef?.kind !== "executionSet" &&
    (binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath) === scope;
  const selectExisting = (binding: WorktreeBinding) => {
    const draft = useDraftExecutionStore.getState().drafts[scope];
    if (current.current !== context || draft?.frozen || draft?.requestId || !selectable(binding))
      return;
    useDraftExecutionStore.getState().choose(scope, {
      mode: "worktree",
      newWorktree: false,
      executionSetId: undefined,
      existingBinding: {
        bindingId: binding.id,
        ...(binding.taskId ? { bindingOwnerTaskId: binding.taskId } : {}),
      },
      worktreeLabel: binding.displayName || binding.branch,
      baseRef: undefined,
      baseRefs: undefined,
      branchName: undefined,
      branchNames: undefined,
    });
  };
  const selectOccupiedBranch = async (branch: GitLocalBranch): Promise<boolean> => {
    if (!worktreeService || !branch.checkedOutPath || branch.isCurrent) return false;
    const bindings = await worktreeService.list({ workspacePath, workspaceIdentity });
    const draft = useDraftExecutionStore.getState().drafts[scope];
    // 源目录分支入口曾直接 git switch 已占用分支；仅当前未提交草稿可改为复用同来源的真实绑定。
    if (current.current !== context || draft?.frozen || draft?.requestId) return true;
    const pathKey = (path: string) => {
      const value = path.replaceAll("\\", "/").replace(/\/+$/, "");
      return /^[a-z]:/i.test(value) ? value.toLowerCase() : value;
    };
    const binding = bindings.find(
      (value) =>
        selectable(value) &&
        value.branch === branch.name &&
        pathKey(value.checkoutPath) === pathKey(branch.checkedOutPath!),
    );
    if (!binding) return false;
    selectExisting(binding);
    return true;
  };
  return { selectOccupiedBranch };
}
