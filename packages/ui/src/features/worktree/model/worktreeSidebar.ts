import type { WorktreeBinding, LCodeGroupedTaskView } from "@lcode/services";
import type { LCodeTaskMeta } from "@lcode/shared";

type SidebarTaskScope = Pick<
  LCodeTaskMeta,
  | "workspacePath"
  | "workspaceIdentity"
  | "taskId"
  | "executionBindingId"
  | "executionSetRef"
  | "executionSetMember"
>;
type WorkspaceScope = { workspacePath: string; workspaceIdentity?: string };
const scopeKey = (scope: WorkspaceScope) => scope.workspaceIdentity?.trim() || scope.workspacePath;

export function canDetachMissingWorkspace(binding: WorktreeBinding): boolean {
  // 首次移除必须确认目录缺失。清理聊天中断后不再投影健康状态，只能继续该绑定的原操作。
  return (
    binding.external === true &&
    binding.ownerRef?.kind === "worktree" &&
    ((binding.status === "missing" && binding.health?.kind === "missing") ||
      (binding.status === "deleting" && binding.deletion?.requestId === `detach:${binding.id}`))
  );
}

export function isExternalHistoryDeletionConfirmed(binding: WorktreeBinding): boolean {
  // 旧版移除也会返回 deleted，只有本次绑定的完整会话清单才能确认已永久删除聊天。
  const ids = binding.deletion?.sessionIds;
  return (
    binding.external === true &&
    binding.ownerRef?.kind === "worktree" &&
    binding.status === "deleted" &&
    binding.deletion?.requestId === `detach:${binding.id}` &&
    Array.isArray(ids) &&
    ids.every((id) => typeof id === "string" && id.trim().length > 0)
  );
}

export function isWorktreeSidebarWorkspace(
  scope: WorkspaceScope,
  bindings: readonly WorktreeBinding[],
) {
  return bindings.some(
    (binding) =>
      (scope.workspacePath === binding.workspacePath ||
        scope.workspacePath === binding.checkoutPath) &&
      (scope.workspaceIdentity?.trim() || binding.workspaceIdentity?.trim()
        ? scopeKey(scope) === scopeKey(binding)
        : true),
  );
}

export function isTaskInSidebarBinding(task: SidebarTaskScope, binding: WorktreeBinding) {
  const origin = {
    workspacePath: binding.originalWorkspacePath,
    workspaceIdentity: binding.originalWorkspaceIdentity,
  };
  // 同路径远端必须同时匹配身份；bindingId 只在对应原项目/执行范围内使用。
  const inScope =
    scopeKey(task) === scopeKey(origin) || isWorktreeSidebarWorkspace(task, [binding]);
  return (
    inScope &&
    (task.executionBindingId?.trim()
      ? task.executionBindingId === binding.id
      : task.taskId === binding.taskId || isWorktreeSidebarWorkspace(task, [binding]))
  );
}

export function isWorktreeSidebarTask(
  task: SidebarTaskScope,
  bindings: readonly WorktreeBinding[],
) {
  // 成员树被整组列表过滤，单成员复用却仍按 binding 排除项目，造成永久 unresolved；其导航归属由源项目决定。
  if (task.executionSetMember && task.executionBindingId?.trim() && !task.executionSetRef)
    return false;
  return (
    Boolean(task.executionSetRef) ||
    Boolean(task.executionBindingId?.trim()) ||
    bindings.some((binding) => isTaskInSidebarBinding(task, binding))
  );
}

/**
 * 创建路径的失效广播签名：同一 scope 下同一 binding 的同一状态只广播一次。
 *
 * 准备轮询每 750ms 读一次 binding，直接按读取结果广播会把轮询放大成侧栏刷新风暴；
 * 只在首次观察到 binding 或状态迁移时换出新签名，调用方据此决定是否广播。
 */
export function worktreeBindingAnnouncementSignature(
  scope: string,
  binding: { id: string; status: string } | null | undefined,
): string | null {
  return binding ? JSON.stringify([scope, binding.id, binding.status]) : null;
}

/** 仅过滤展示副本：分组拖拽和持久成员继续使用完整 owner 投影，防止隐藏成员被写丢。 */
export function filterOrdinaryGroupedView(
  view: LCodeGroupedTaskView,
  bindings: readonly WorktreeBinding[],
): LCodeGroupedTaskView {
  return {
    ...view,
    nodes: view.nodes.flatMap<LCodeGroupedTaskView["nodes"][number]>((node) =>
      node.type === "task"
        ? isWorktreeSidebarTask(node.task, bindings)
          ? []
          : [node]
        : [{ ...node, tasks: node.tasks.filter((task) => !isWorktreeSidebarTask(task, bindings)) }],
    ),
  };
}
