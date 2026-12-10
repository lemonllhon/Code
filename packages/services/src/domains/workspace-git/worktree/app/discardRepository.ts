import { join } from "node:path";
import type { WorktreeBinding, WorktreeIntegration } from "../contract.js";
import type { WorktreeContext } from "./ports.js";

/** 原仓库已被外部移除时只能清理元数据，不能把剩余文件或新出现的 Git 仓库当作已删除资源。 */
export async function assertDiscardResourcesAbsent(
  { store }: WorktreeContext,
  binding: WorktreeBinding,
  operation?: WorktreeIntegration | null,
) {
  const paths = [
    binding.commonDirectory,
    join(binding.repositoryRoot, ".git"),
    binding.checkoutPath,
    ...(operation
      ? [operation.checkoutPath, ...(operation.targetTemporary ? [operation.targetPath] : [])]
      : []),
  ];
  if ((await Promise.all(paths.map((path) => store.exists(path)))).some(Boolean))
    throw new Error(
      "Repository resources remaining or reappeared; preserve them before retrying deletion",
    );
}

export async function inspectDiscardRepository(
  context: WorktreeContext,
  binding: WorktreeBinding,
  operation?: WorktreeIntegration | null,
) {
  if (binding.deletion?.repositoryMissing) {
    await assertDiscardResourcesAbsent(context, binding, operation);
    return null;
  }
  // 不按 Git 错误字符串猜测删除；仅物理缺失可进入同一 journal 的元数据清理阶段。
  if (
    !(await context.store.exists(binding.commonDirectory)) &&
    !(await context.store.exists(join(binding.repositoryRoot, ".git")))
  ) {
    await assertDiscardResourcesAbsent(context, binding, operation);
    return null;
  }
  return context.git.inspect(binding.repositoryRoot);
}
