import type { WorktreeContext } from "./ports.js";

/** 调用者持有 checkout lease，并已用绑定的删除记录或归档快照确认清理范围。 */
export async function removeManagedCheckout(
  { store, git }: WorktreeContext,
  checkout: {
    id: string;
    checkoutPath: string;
    checkoutRoot?: string;
    checkoutName?: string;
    repositoryRoot: string;
  },
) {
  await store.assertManagedPath(checkout.checkoutPath);
  // 目录名由首次创建冻结；核验不能再假定末级目录总是 binding.id，且默认根需同时兼容祖先软链接规范化路径。
  const matchesRecord =
    checkout.checkoutRoot || checkout.checkoutName
      ? checkout.checkoutPath ===
        store.checkout(checkout.id, checkout.checkoutRoot, checkout.checkoutName)
      : checkout.checkoutPath === (await store.defaultCheckout(checkout.id)) ||
        checkout.checkoutPath === store.checkout(checkout.id);
  if (!matchesRecord) throw new Error("Managed worktree record path does not match its ID");
  if (await git.registered(checkout.repositoryRoot, checkout.checkoutPath)) {
    try {
      await git.command(checkout.repositoryRoot, [
        "worktree",
        "remove",
        "--force",
        checkout.checkoutPath,
      ]);
    } catch (error) {
      // 日志已确认 remove 失败也会解除登记；仍有登记时保留原错误，不能绕过 Git 删除保护。
      if (await git.registered(checkout.repositoryRoot, checkout.checkoutPath)) throw error;
    }
  }
  if (await git.registered(checkout.repositoryRoot, checkout.checkoutPath))
    throw new Error("Managed worktree registration still exists after removal");
  await store.removeCheckout(checkout.checkoutPath);
  if (await store.exists(checkout.checkoutPath))
    throw new Error("Managed worktree directory still exists after removal");
}
