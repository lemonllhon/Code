import { isRemoteWorkspaceIdentity, type TeamRoom } from "@lcode/shared";
import { ILCodeAgentService, type ServiceCollection } from "@lcode/services";

export interface TeamChatRemoteRegistryLike {
  getSession(remoteSessionId: string): {
    remoteSessionId: string;
    workspaceIdentity?: string;
    workspacePath?: string;
  } | null;
  findSessionForWorkspace(scope: { workspacePath: string; workspaceIdentity?: string }): {
    remoteSessionId: string;
    workspaceIdentity?: string;
  } | null;
  resolveScopedServices(scope: {
    kind: "remote";
    remoteSessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
  }): ServiceCollection;
}

/**
 * 为团队群聊解析目标执行 Agent：
 * - 自由群或本地项目 → 本机 Local Host `ILCodeAgentService`
 * - 远端 SSH/WSL 项目 → 经 `windowRemoteConnectionRegistry` 精确路由至对应远端 `ILCodeAgentService`；
 *   远端未连接时严格 fail-closed 返回 `null`，绝不静默回退到本机执行。
 */
export function resolveTeamChatAgentForHost(params: {
  room: TeamRoom;
  registry: TeamChatRemoteRegistryLike;
  getLocalServices: () => ServiceCollection | null;
}): ILCodeAgentService | null {
  const { project } = params.room;
  if (!project) return params.getLocalServices()?.getOptional(ILCodeAgentService) ?? null;

  const isRemote =
    Boolean(project.remoteSessionId) ||
    Boolean(project.workspaceIdentity && isRemoteWorkspaceIdentity(project.workspaceIdentity));
  if (!isRemote) {
    return params.getLocalServices()?.getOptional(ILCodeAgentService) ?? null;
  }

  const bySession = project.remoteSessionId
    ? params.registry.getSession(project.remoteSessionId)
    : null;
  const matched =
    bySession ??
    params.registry.findSessionForWorkspace({
      workspacePath: project.workspacePath,
      ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
    });
  const identity = matched?.workspaceIdentity ?? project.workspaceIdentity;
  if (!matched || !identity) return null;

  try {
    return (
      params.registry
        .resolveScopedServices({
          kind: "remote",
          remoteSessionId: matched.remoteSessionId,
          workspacePath: project.workspacePath,
          workspaceIdentity: identity,
        })
        .getOptional(ILCodeAgentService) ?? null
    );
  } catch (_remoteDisconnected) {
    // 远端连接在路由边界断开时严格返回 null（fail-closed），避免落到本机 Host。
    return null;
  }
}
