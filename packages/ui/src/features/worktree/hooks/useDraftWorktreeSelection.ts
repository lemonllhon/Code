import { useEffect, useMemo, useRef } from "react";
import { isSameLocalProjectPath, type GitLocalBranch } from "@lcode/shared";
import type { WorktreeBinding } from "@lcode/services";
import { useDraftExecutionStore } from "@/features/worktree/store/draftExecutionStore.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import { useServices } from "@/shared/hooks/useServices.js";

export function useDraftWorktreeSelection(
  workspacePath: string,
  workspaceIdentity?: string,
  draftScope?: string,
) {
  const { worktreeService } = useServices();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const scope = draftScope ?? workspaceKey;
  const context = useMemo(
    () => ({ scope, workspaceKey, workspacePath, worktreeService }),
    [scope, workspaceKey, workspacePath, worktreeService],
  );
  const current = useRef<typeof context | null>(context);
  const lookup = useRef(0);
  const attachRequest = useRef<{
    context: typeof context;
    path: string;
    branch: string;
    id: string;
  } | null>(null);
  current.current = context;
  useEffect(() => {
    current.current = context;
    return () => {
      if (current.current === context) current.current = null;
    };
  }, [context]);
  // 成员树曾被独立树菜单的 owner 过滤一并排除，错误落回 git switch；分支入口复用真实绑定，Host 裁决其工作集 admission。
  const readyInOrigin = (binding: WorktreeBinding) =>
    binding.status === "ready" &&
    (binding.originalWorkspaceIdentity?.trim() || binding.originalWorkspacePath) === workspaceKey;
  // 原因：已通过 attachWorkspace 显式接入的外部工作树（binding.external === true）原先被 !binding.external 拦截，
  // 导致源目录分支切换器与执行目录「复用已有工作树」均无法切入；未接入的外部 git worktree 不在 list() 返回列表中，仍保持占用保护。
  const reusable = (binding: WorktreeBinding) => readyInOrigin(binding);
  const selectable = (binding: WorktreeBinding) =>
    reusable(binding) && binding.ownerRef?.kind !== "executionSet";
  const selectExisting = (binding: WorktreeBinding, reuseBaseBranch?: string) => {
    const draft = useDraftExecutionStore.getState().drafts[scope];
    if (current.current !== context || draft?.frozen || draft?.requestId || !readyInOrigin(binding))
      return false;
    useDraftExecutionStore.getState().choose(scope, {
      mode: "worktree",
      newWorktree: false,
      executionSetId: undefined,
      existingBinding: {
        bindingId: binding.id,
        ...(binding.taskId ? { bindingOwnerTaskId: binding.taskId } : {}),
      },
      reuseBaseBranch,
      worktreeLabel: binding.displayName || binding.branch,
      baseRef: undefined,
      baseRefs: undefined,
      branchName: undefined,
      branchNames: undefined,
    });
    return true;
  };
  const startLookup = (signal?: AbortSignal) => {
    const ticket = ++lookup.current;
    const draftBefore = useDraftExecutionStore.getState().drafts[scope];
    return () => {
      const draft = useDraftExecutionStore.getState().drafts[scope];
      // 旧查询可能晚于关闭浮层、切换项目或首次发送，不能覆盖新的执行意图。
      return (
        !signal?.aborted &&
        ticket === lookup.current &&
        current.current === context &&
        draft === draftBefore &&
        !draft?.frozen &&
        !draft?.requestId
      );
    };
  };
  const selectOccupiedBranch = async (branch: GitLocalBranch): Promise<boolean> => {
    const checkoutPath = branch.checkedOutPath;
    if (!worktreeService || !checkoutPath || branch.isCurrent) return false;
    const isCurrent = startLookup();
    if (!isCurrent()) return true;
    const bindings = await worktreeService.list({ workspacePath, workspaceIdentity });
    // 源目录分支入口曾直接 git switch 已占用分支；仅当前未提交草稿可改为复用同来源的真实绑定。
    if (!isCurrent()) return true;
    const binding = bindings.find(
      (value) =>
        reusable(value) &&
        value.branch === branch.name &&
        isSameLocalProjectPath(value.checkoutPath, checkoutPath),
    );
    return Boolean(binding && selectExisting(binding));
  };
  const selectExistingBranch = async (branch: GitLocalBranch, signal?: AbortSignal) => {
    const checkoutPath = branch.checkedOutPath;
    if (!worktreeService || !checkoutPath || branch.isCurrent || signal?.aborted) return false;
    const isCurrent = startLookup(signal);
    if (!isCurrent()) return false;
    const worktreeScope = { workspacePath, workspaceIdentity };
    const bindings = await worktreeService.list(worktreeScope);
    if (!isCurrent()) return false;
    const matching = bindings.find((binding) =>
      isSameLocalProjectPath(binding.checkoutPath, checkoutPath),
    );
    if (matching) return matching.branch === branch.name && selectExisting(matching, branch.name);

    const options = await worktreeService.getCreationOptions(worktreeScope);
    if (!isCurrent()) return false;
    const candidate = options.externalWorktrees.find(
      (tree) => tree.branch === branch.name && isSameLocalProjectPath(tree.path, checkoutPath),
    );
    if (!candidate) return false;
    const previous = attachRequest.current;
    const request =
      previous?.context === context &&
      previous.path === candidate.path &&
      previous.branch === branch.name
        ? previous
        : { context, path: candidate.path, branch: branch.name, id: crypto.randomUUID() };
    attachRequest.current = request;
    try {
      const attached = await worktreeService.attachWorkspace({
        ...worktreeScope,
        checkoutPath: candidate.path,
        expectedBranch: branch.name,
        requestId: request.id,
      });
      return (
        isCurrent() &&
        attached.external === true &&
        attached.branch === branch.name &&
        isSameLocalProjectPath(attached.checkoutPath, checkoutPath) &&
        selectExisting(attached, branch.name)
      );
    } finally {
      // 回复可能丢失，但接入已经落盘。真实列表从原 Host 重新读取并决定下次是否复用。
      useWorktreeLifecycleStore.getState().invalidate(workspacePath, workspaceIdentity);
    }
  };
  const selectExistingById = async (bindingId: string) => {
    if (!worktreeService) throw new Error("Worktree service is unavailable");
    const isCurrent = startLookup();
    if (!isCurrent()) return;
    const bindings = await worktreeService.list({ workspacePath, workspaceIdentity });
    if (!isCurrent()) return;
    const binding = bindings.find((item) => item.id === bindingId && selectable(item));
    if (!binding)
      throw new Error("Selected worktree is no longer available; refresh and choose again");
    selectExisting(binding);
  };
  return { selectOccupiedBranch, selectExistingBranch, selectExistingById, selectable };
}
