import type { WorktreeBinding } from "../contract.js";
import { WorktreeHealthError } from "./bindingHealth.js";
import type { WorktreeContext } from "./ports.js";

/** 只有单树永久删除可保留另一个已提交的分支；不改变执行准入、归档或工作集的分支约束。 */
export async function inspectDiscardCheckout(
  { git, store }: WorktreeContext,
  binding: WorktreeBinding,
  ready: (binding: WorktreeBinding) => Promise<void>,
) {
  const { checkoutPath, repositoryRoot, deletion } = binding;
  let preservedCheckout = deletion?.preservedCheckout;
  const exists = await store.exists(checkoutPath);
  const registered = await git.registered(repositoryRoot, checkoutPath);
  if (exists && registered) {
    try {
      await ready(preservedCheckout ? { ...binding, branch: preservedCheckout.branch } : binding);
    } catch (error) {
      // 原因：用户从任务分支切走后，健康检查会拒绝整个删除流程。只在首次确认时
      // 识别该分支，旧 journal、重试和其他归属错误都不能借此扩大原删除范围。
      if (
        !(error instanceof WorktreeHealthError) ||
        error.kind !== "branch-changed" ||
        deletion ||
        binding.status !== "ready" ||
        binding.ownerRef?.kind === "executionSet"
      )
        throw error;
      const { branch, head } = await git.inspect(checkoutPath);
      if (!branch || branch === binding.branch) throw error;
      preservedCheckout = { branch, head };
    }
  } else if (
    (exists && !deletion && !binding.snapshot) ||
    (preservedCheckout && exists !== registered)
  ) {
    throw new Error("Worktree ownership is missing; preserve the existing directory");
  }
  if (preservedCheckout) {
    // 切走后原分支可能已被另一目录使用；必须在关闭会话和物理移除前阻止删除。
    if ((await git.listWorktrees(repositoryRoot)).some((entry) => entry.branch === binding.branch))
      throw new Error(
        "Task branch is checked out in another worktree; switch branches before deleting",
      );
    if (exists) {
      await git.assertIdle(checkoutPath, "remove");
      // 删除确认覆盖整个目录和忽略文件。切换后的分支不在删除范围内，必须保住其未提交改动。
      const dirty = await git.command(checkoutPath, [
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
        "--ignore-submodules=none",
      ]);
      if (dirty)
        throw new WorktreeHealthError(
          "branch-changed",
          "Switched worktree has uncommitted changes; commit or stash them before deleting",
        );
      const target = await git.resolveTarget(repositoryRoot, preservedCheckout.branch);
      if (target.path !== checkoutPath || target.head !== preservedCheckout.head)
        throw new WorktreeHealthError(
          "branch-changed",
          "Worktree branch has changed during deletion; preserve the newer work",
        );
    }
  }
  return { registered, preservedCheckout };
}
