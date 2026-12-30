import type { CreateTaskOptions } from "@/features/app-shell/layout/types.js";

export function skillCreatorTarget(
  target: {
    workspacePath?: string | null;
    workspaceIdentity?: string;
    localProjectId?: string;
    remoteSessionId?: string;
  },
  resolution: { rpcReady: boolean; isRemoteTarget: boolean; remoteSessionId: string | null },
): Pick<CreateTaskOptions, "expectedWorkspaceKey" | "targetWorkspace"> | null {
  const { workspacePath, localProjectId, remoteSessionId } = target;
  const workspaceIdentity = target.workspaceIdentity?.trim() || undefined;
  if (!workspacePath || !resolution.rpcReady) return null;
  if (resolution.isRemoteTarget && (!workspaceIdentity || !resolution.remoteSessionId)) return null;
  if (remoteSessionId && remoteSessionId !== resolution.remoteSessionId) return null;
  // 设置选择的工作区可能不是当前焦点，回退到焦点会把另一台主机的创建器引用写到错误的草稿。
  return {
    targetWorkspace: { workspacePath, workspaceIdentity, localProjectId },
    expectedWorkspaceKey: workspaceIdentity || workspacePath,
  };
}
