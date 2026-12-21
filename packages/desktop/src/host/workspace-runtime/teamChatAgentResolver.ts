import { isRemoteWorkspaceIdentity, type TeamRoom } from "@lcode/shared";
import { ILCodeAgentService, ILCodeTaskService, type ServiceCollection } from "@lcode/services";

export interface TeamChatRemoteRegistryLike {
  getSession(remoteSessionId: string): {
    remoteSessionId: string;
    workspaceIdentity?: string;
    workspacePath?: string;
  } | null;
  findSessionForWorkspace(scope: { workspacePath: string; workspaceIdentity?: string }): {
    remoteSessionId: string;
    workspaceIdentity?: string;
    workspacePath?: string;
  } | null;
  resolveScopedServices(scope: {
    kind: "remote";
    remoteSessionId: string;
    workspacePath: string;
    workspaceIdentity: string;
  }): ServiceCollection;
}

interface TeamChatHostContext {
  registry: TeamChatRemoteRegistryLike;
  getLocalServices: () => ServiceCollection | null;
}

function resolveTeamAttachment(
  registry: TeamChatRemoteRegistryLike,
  project: NonNullable<TeamRoom["project"]>,
) {
  const workspaceIdentity = project.workspaceIdentity?.trim();
  if (!workspaceIdentity) return null;
  const { workspacePath } = project;
  try {
    const bySession = project.remoteSessionId ? registry.getSession(project.remoteSessionId) : null;
    // 换段或重连后路径可能相同。只有原连接已消失才允许按完整身份重查，不能用同路径的另一台主机。
    const matched =
      bySession ?? registry.findSessionForWorkspace({ workspacePath, workspaceIdentity });
    if (
      !matched ||
      matched.workspaceIdentity !== workspaceIdentity ||
      (matched.workspacePath !== undefined && matched.workspacePath !== workspacePath) ||
      (bySession && bySession.remoteSessionId !== project.remoteSessionId)
    ) {
      return null;
    }
    const remoteSessionId = matched.remoteSessionId;
    const services = registry.resolveScopedServices({
      kind: "remote",
      remoteSessionId,
      workspacePath,
      workspaceIdentity,
    });
    return { services, remoteSessionId };
  } catch {
    // 连接失效或存在多个匹配的 attachment，交给上层提示重连。
    return null;
  }
}

export function createTeamChatHostResolvers(context: TeamChatHostContext) {
  return {
    resolveTeamChatAgentService: (room: TeamRoom) =>
      resolveTeamChatAgentForHost({ ...context, room }),
    resolveTeamChatCleanup: (project: NonNullable<TeamRoom["project"]>) => {
      const attached = resolveTeamAttachment(context.registry, project);
      if (!attached) return null;
      const agentService = attached.services.getOptional(ILCodeAgentService);
      const taskService = attached.services.getOptional(ILCodeTaskService);
      return agentService && taskService
        ? { agentService, taskService, remoteSessionId: attached.remoteSessionId }
        : null;
    },
  };
}

/**
 * 为团队群聊解析目标执行 Agent：
 * - 自由群或本地项目 → 本机 Local Host `ILCodeAgentService`
 * - 远端 SSH/WSL 项目 → 经 `windowRemoteConnectionRegistry` 精确路由至对应远端 `ILCodeAgentService`；
 *   远端未连接时严格 fail-closed 返回 `null`，绝不静默回退到本机执行。
 */
export function resolveTeamChatAgentForHost(
  params: TeamChatHostContext & { room: TeamRoom },
): ILCodeAgentService | null {
  const { project } = params.room;
  if (!project) return params.getLocalServices()?.getOptional(ILCodeAgentService) ?? null;

  const isRemote =
    Boolean(project.remoteSessionId) ||
    Boolean(project.workspaceIdentity && isRemoteWorkspaceIdentity(project.workspaceIdentity)) ||
    isRemoteWorkspaceIdentity(project.workspaceKey);
  if (!isRemote) {
    return params.getLocalServices()?.getOptional(ILCodeAgentService) ?? null;
  }

  return (
    resolveTeamAttachment(params.registry, project)?.services.getOptional(ILCodeAgentService) ??
    null
  );
}
