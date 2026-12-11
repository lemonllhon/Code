import {
  isProjectCombinationId,
  resolveWorkspaceKey,
  type LCodeWorkspaceRef,
  type ProjectContextSnapshot,
} from "@lcode/shared";

/** 普通会话没有 worktree 授权，不能通过附加 origin 字段切换配置目录。 */
export function projectPromptOrigin(workspace: LCodeWorkspaceRef) {
  const reference = workspace.executionSetRef;
  const origin = workspace.originWorkspacePath
    ? {
        workspacePath: workspace.originWorkspacePath,
        workspaceIdentity: workspace.originWorkspaceIdentity,
      }
    : undefined;
  if (
    workspace.workspaceKey !== resolveWorkspaceKey(workspace) ||
    (workspace.originWorkspaceIdentity && !origin) ||
    (origin &&
      !reference &&
      !workspace.executionBindingId &&
      (origin.workspacePath !== workspace.workspacePath ||
        resolveWorkspaceKey(origin) !== resolveWorkspaceKey(workspace))) ||
    (reference &&
      ((origin &&
        (origin.workspacePath !== reference.origin.workspacePath ||
          resolveWorkspaceKey(origin) !== resolveWorkspaceKey(reference.origin))) ||
        (workspace.projectCombinationId && workspace.projectCombinationId !== reference.projectId)))
  )
    throw new Error("Configuration workspace scope mismatch");
  return reference?.origin ?? origin ?? workspace;
}

export function assertFrozenPromptScope(
  workspace: LCodeWorkspaceRef,
  frozen?: ProjectContextSnapshot,
) {
  const origin = projectPromptOrigin(workspace);
  const id = workspace.executionSetRef?.projectId ?? workspace.projectCombinationId;
  if (
    (id && id !== frozen?.projectId) ||
    workspace.executionSetRef?.executionSetId !== frozen?.executionSetId ||
    (frozen &&
      (frozen.origin.workspacePath !== origin.workspacePath ||
        resolveWorkspaceKey(frozen.origin) !== resolveWorkspaceKey(origin) ||
        (isProjectCombinationId(frozen.projectId) && !id)))
  )
    throw new Error("Frozen configuration project scope mismatch");
}
