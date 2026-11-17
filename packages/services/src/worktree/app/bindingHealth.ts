import type { WorktreeBinding } from "../contract.js";
import type { WorktreeContext } from "./ports.js";

export class WorktreeHealthError extends Error {
  constructor(
    readonly kind: NonNullable<WorktreeBinding["health"]>["kind"],
    message: string,
  ) {
    super(message);
  }
}
export function createBindingReadiness({ store, git }: WorktreeContext) {
  return async (binding: WorktreeBinding) => {
    if (!(await store.exists(binding.checkoutPath)))
      throw new WorktreeHealthError(
        "missing",
        `${binding.originalWorkspacePath} (${binding.checkoutPath}): Worktree directory is missing; restore the worktree, or remove this directory from the project before sending again`,
      );
    // 先识别外部删除，避免 managed-root 验证为只读健康检查重新创建已删除的父目录。
    if (!binding.external) await store.assertManagedPath(binding.checkoutPath);
    if (!(await git.registered(binding.repositoryRoot, binding.checkoutPath)))
      throw new WorktreeHealthError(
        "ownership-changed",
        "Managed worktree registration is missing",
      );
    const info = await git.inspect(binding.checkoutPath);
    if (info.root !== binding.checkoutPath || info.commonDirectory !== binding.commonDirectory)
      throw new WorktreeHealthError(
        "ownership-changed",
        "Worktree ownership or branch has changed",
      );
    if (info.branch !== binding.branch)
      throw new WorktreeHealthError(
        "branch-changed",
        `Worktree ownership or branch has changed: expected ${binding.branch}, found ${info.branch || "HEAD"}`,
      );
  };
}
export async function projectBindingHealth(
  binding: WorktreeBinding,
  ready: (binding: WorktreeBinding) => Promise<void>,
): Promise<WorktreeBinding> {
  if (!["ready", "restoring", "missing"].includes(binding.status)) return binding;
  try {
    await ready(binding);
    return binding;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 列表与详情必须读取同一健康事实；恢复中的失败不能丢掉继续原 journal 的入口。
    return {
      ...binding,
      status: binding.status === "restoring" ? "restoring" : "missing",
      error: message,
      health: { kind: error instanceof WorktreeHealthError ? error.kind : "unavailable", message },
    };
  }
}
