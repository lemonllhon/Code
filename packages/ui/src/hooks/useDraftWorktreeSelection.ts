import { useEffect, useMemo, useRef } from "react";
import type { GitLocalBranch } from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import { useDraftExecutionStore } from "@/store/draftExecutionStore.js";
import { useServices } from "./useServices.js";

export function useDraftWorktreeSelection(
  workspacePath: string,
  workspaceIdentity?: string,
  draftScope?: string,
) {
  const { worktreeService } = useServices();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const scope = draftScope ?? workspaceKey;
  const context = useMemo(
    () => ({ scope, workspacePath, worktreeService }),
    [scope, workspacePath, worktreeService],
  );
  const current = useRef<typeof context | null>(context);
  const lookup = useRef(0);
  current.current = context;
  useEffect(() => {
    current.current = context;
    return () => {
      if (current.current === context) current.current = null;
    };
  }, [context]);
  // 成员树曾被独立树菜单的 owner 过滤一并排除，错误落回 git switch；分支入口复用真实绑定，Host 裁决其工作集 admission。
  const reusable = (binding: WorktreeBinding) =>
    binding.status === "ready" &&
    !binding.external &&
    (binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath) === workspaceKey;
  const selectable = (binding: WorktreeBinding) =>
    reusable(binding) && binding.ownerRef?.kind !== "executionSet";
  const selectExisting = (binding: WorktreeBinding) => {
    const draft = useDraftExecutionStore.getState().drafts[scope];
    if (current.current !== context || draft?.frozen || draft?.requestId || !reusable(binding))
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
    const ticket = ++lookup.current;
    const draftBefore = useDraftExecutionStore.getState().drafts[scope];
    const bindings = await worktreeService.list({ workspacePath, workspaceIdentity });
    const draft = useDraftExecutionStore.getState().drafts[scope];
    // 源目录分支入口曾直接 git switch 已占用分支；仅当前未提交草稿可改为复用同来源的真实绑定。
    if (
      ticket !== lookup.current ||
      current.current !== context ||
      draft !== draftBefore ||
      draft?.frozen ||
      draft?.requestId
    )
      return true;
    const pathKey = (path: string) => {
      const value = path.replaceAll("\\", "/").replace(/\/+$/, "");
      return /^[a-z]:/i.test(value) ? value.toLowerCase() : value;
    };
    const binding = bindings.find(
      (value) =>
        reusable(value) &&
        value.branch === branch.name &&
        pathKey(value.checkoutPath) === pathKey(branch.checkedOutPath!),
    );
    if (!binding) return false;
    selectExisting(binding);
    return true;
  };
  const selectExistingById = async (bindingId: string) => {
    if (!worktreeService) throw new Error("Worktree service is unavailable");
    const ticket = ++lookup.current;
    const draftBefore = useDraftExecutionStore.getState().drafts[scope];
    const bindings = await worktreeService.list({ workspacePath, workspaceIdentity });
    // 用户切换源目录/分支或冻结首发后，旧候选读取不能覆盖较新的草稿意图。
    if (
      ticket !== lookup.current ||
      current.current !== context ||
      useDraftExecutionStore.getState().drafts[scope] !== draftBefore
    )
      return;
    const binding = bindings.find((item) => item.id === bindingId && selectable(item));
    if (!binding)
      throw new Error("Selected worktree is no longer available; refresh and choose again");
    selectExisting(binding);
  };
  return { selectOccupiedBranch, selectExistingById, selectable };
}
