import {
  isRemoteWorkspaceIdentity,
  projectMemberIsInOrigin,
  replaceRemoteWorkspaceIdentityPath,
  resolveWorkspaceKey,
  executionSetResourcePlans,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
export function assertExecutionSetMemberInOrigin(
  snapshot: Pick<ExecutionSetSnapshot, "origin">,
  member: Pick<
    ExecutionSetSnapshot["projectContext"]["members"][number],
    "sourcePath" | "source" | "workspaceIdentity"
  >,
): void {
  // 根因：单端工作集 owner 仅控制 origin Host，直接用 origin identity 改写异端成员路径会探测到错误设备的同名目录。
  // 修复依据：在准备预检前核对成员 source 与 workspaceIdentity 归属，跨设备成员显式拒绝。
  const originIdentity = snapshot.origin.workspaceIdentity?.trim() || undefined;
  if (
    !projectMemberIsInOrigin({ path: member.sourcePath, source: member.source }, originIdentity)
  ) {
    throw new Error(
      `${member.sourcePath}: cross-device folders cannot join an execution set on this Host`,
    );
  }
  const memberIdentity = member.workspaceIdentity?.trim() || undefined;
  if (memberIdentity && !originIdentity) {
    throw new Error(
      `${member.sourcePath}: cross-device folders cannot join an execution set on this Host`,
    );
  }
  if (
    memberIdentity &&
    originIdentity &&
    isRemoteWorkspaceIdentity(originIdentity) &&
    (replaceRemoteWorkspaceIdentityPath(memberIdentity, "/") ?? memberIdentity) !==
      (replaceRemoteWorkspaceIdentityPath(originIdentity, "/") ?? originIdentity)
  ) {
    throw new Error(
      `${member.sourcePath}: cross-device folders cannot join an execution set on this Host`,
    );
  }
}
export function executionSetMemberScope(snapshot: ExecutionSetSnapshot, sourcePath: string) {
  const identity = snapshot.origin.workspaceIdentity
    ? replaceRemoteWorkspaceIdentityPath(snapshot.origin.workspaceIdentity, sourcePath)
    : undefined;
  if (snapshot.origin.workspaceIdentity && !identity)
    throw new Error("Invalid remote execution set source identity");
  return { workspacePath: sourcePath, ...(identity ? { workspaceIdentity: identity } : {}) };
}
export function assertExecutionSetScope(
  snapshot: ExecutionSetSnapshot,
  scope: { workspacePath: string; workspaceIdentity?: string },
) {
  if (resolveWorkspaceKey(snapshot.origin) !== resolveWorkspaceKey(scope))
    throw new Error("Execution set belongs to another project source");
}
export function executionSetOwner(executionSetId: string, repositoryId: string) {
  return { kind: "executionSet" as const, executionSetId, repositoryId };
}
/** 生命周期与只读状态也必须覆盖已分配但尚未发布的候选资源。 */
export function executionSetRepositories(snapshot: ExecutionSetSnapshot) {
  return executionSetResourcePlans(snapshot);
}
