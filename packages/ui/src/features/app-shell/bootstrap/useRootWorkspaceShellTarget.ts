import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { resolveRootWorkspaceShellTarget } from "./rootWorkspaceShellTarget.js";

/** 解析 Root 壳层的当前工作区目标及有效 remoteSessionId，避免 tab 与 session store 漂移。 */
export function useRootWorkspaceShellTarget(params: {
  activeWorkspaceTab: WorkspaceTabState | null;
  activeWorkspacePath: string | null;
  activeWorkspaceIdentity: string | null;
  workspaceTabs: readonly WorkspaceTabState[];
}) {
  const target = resolveRootWorkspaceShellTarget(params);
  const resolution = useWorkspaceServicesResolution(
    target.workspaceShellPath,
    target.workspaceRemoteSessionId,
    target.workspaceIdentity,
    target.remoteTarget,
  );
  // 修复依据：草稿准备或恢复期 tab 可能尚未回填 remoteSessionId，但 session store 已建立权威绑定；
  // 统一向下透传有效 remoteSessionId，避免 App/SessionPane/通知注册表与远端连接脱节。
  return {
    workspaceShellPath: target.workspaceShellPath,
    workspaceShellIdentity: target.workspaceIdentity,
    workspaceShellRemoteTarget: target.remoteTarget,
    workspaceScopedServices: resolution.services,
    effectiveWorkspaceRemoteSessionId:
      target.workspaceRemoteSessionId ?? resolution.remoteSessionId ?? undefined,
  };
}
