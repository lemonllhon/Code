import type { RemoteTarget, WorkspacePurpose } from "@lcode/shared";
import {
  resolveWorkspaceRemoteSessionId,
  type WorkspaceServiceResolverState,
} from "@/features/app-shell/model/workspaceServiceResolver.js";

interface AppWorkspaceRpcTarget {
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: unknown;
}

function normalizeOptionalString(value?: string | null): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

export function resolveAppWorkspaceRpcTarget({
  activeTarget,
  explicitWorkspaceIdentity,
  explicitRemoteSessionId,
}: {
  activeTarget: AppWorkspaceRpcTarget;
  explicitWorkspaceIdentity?: string;
  explicitRemoteSessionId?: string;
}): AppWorkspaceRpcTarget {
  return {
    workspaceIdentity:
      normalizeOptionalString(activeTarget.workspaceIdentity) ??
      normalizeOptionalString(explicitWorkspaceIdentity),
    remoteSessionId:
      normalizeOptionalString(activeTarget.remoteSessionId) ??
      normalizeOptionalString(explicitRemoteSessionId),
    remoteTarget: activeTarget.remoteTarget,
  };
}

export function resolveDraftWorkspaceTabOptions(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  workspacePurpose?: WorkspacePurpose;
  localProjectId?: string;
  remoteSessionState: WorkspaceServiceResolverState<unknown> & {
    sessionsById: Record<string, { target?: RemoteTarget }>;
  };
}) {
  // 修复依据：项目准备完成后同步提取已绑定的 remoteSessionId/remoteTarget 写回 tab，
  // 避免新建或重开远程项目 tab 缺少 remoteSessionId 导致空态项目菜单误判为断连或壳层丢路由。
  const remoteSessionId = params.workspaceIdentity
    ? resolveWorkspaceRemoteSessionId(
        { workspacePath: params.workspacePath, workspaceIdentity: params.workspaceIdentity },
        params.remoteSessionState,
      )
    : undefined;
  const remoteTarget = remoteSessionId
    ? params.remoteSessionState.sessionsById[remoteSessionId]?.target
    : undefined;
  const shouldMerge = Boolean(params.workspacePurpose || params.localProjectId || remoteSessionId);
  const options =
    params.workspaceIdentity ||
    params.workspacePurpose ||
    params.localProjectId ||
    remoteSessionId ||
    remoteTarget
      ? {
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          ...(params.workspacePurpose ? { workspacePurpose: params.workspacePurpose } : {}),
          ...(params.localProjectId ? { localProjectId: params.localProjectId } : {}),
          ...(remoteSessionId ? { remoteSessionId } : {}),
          ...(remoteTarget ? { remoteTarget } : {}),
        }
      : undefined;
  return { options, shouldMerge };
}

/** 严格按本地/远端身份匹配 tab，避免无 identity 的本地工作区命中排在前面的同路径远端 tab。 */
export function resolveWorkspacePurposeForTab(
  tabs: ReadonlyArray<{
    workspacePath: string;
    workspaceIdentity?: string;
    workspacePurpose?: WorkspacePurpose;
  }>,
  workspacePath: string,
  workspaceIdentity?: string,
): WorkspacePurpose {
  const normalizedIdentity = normalizeOptionalString(workspaceIdentity);
  return (
    tabs.find(
      (tab) =>
        tab.workspacePath === workspacePath &&
        (normalizedIdentity
          ? normalizeOptionalString(tab.workspaceIdentity) === normalizedIdentity
          : !normalizeOptionalString(tab.workspaceIdentity)),
    )?.workspacePurpose ?? "project"
  );
}
