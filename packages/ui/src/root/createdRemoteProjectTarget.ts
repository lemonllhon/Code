import {
  findProjectDefinition,
  isProjectCombinationId,
  projectCombinationId,
  type AppSettings,
  type LocalProjectCreateRequest,
  type RemoteDeviceDefinition,
} from "@lcode/shared";

/**
 * 新建远端项目（含同主目录组合项目）保存后，从最新设置中解析设备配置、真实主目录与项目 ID，
 * 避免后续打开远端 tab 时丢失 localProjectId 或退回匹配基础项目。
 */
export function resolveCreatedRemoteProjectTarget(
  settings: Pick<AppSettings, "localProjects" | "projectDefinitions" | "remoteDevices">,
  request: LocalProjectCreateRequest,
): {
  profile: RemoteDeviceDefinition;
  primaryFolderPath: string;
  localProjectId?: string;
} {
  const primaryMember = request.members?.find((member) => member.id === request.primaryMemberId);
  const source = primaryMember?.source;
  if (source?.kind !== "remote") throw new Error("Remote primary folder requires a saved device");
  const profile = settings.remoteDevices?.devices.find((device) => device.id === source.deviceId);
  if (!profile) throw new Error("Remote device was removed. Select a device again.");
  const primaryFolderPath = primaryMember?.path ?? request.sourceFolderPaths[0]!;
  const projects = settings.projectDefinitions?.projects ?? settings.localProjects;
  const requestedId = request.projectId?.trim();
  const byRequestedId = requestedId
    ? projects.find(
        (project) => project.id === projectCombinationId(requestedId) || project.id === requestedId,
      )
    : undefined;
  const matched =
    byRequestedId ?? findProjectDefinition(projects, primaryFolderPath, request.workspaceIdentity);
  return {
    profile,
    primaryFolderPath: matched?.primaryFolderPath ?? primaryFolderPath,
    localProjectId: matched?.id,
  };
}

export interface RemoteProjectDialogTabLike {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  localProjectId?: string;
}

export type RemoteProjectDialogTabDecision =
  | { kind: "activate"; localProjectId?: string }
  | { kind: "merge"; remoteSessionId: string; localProjectId?: string }
  | { kind: "bindNew"; localProjectId?: string };

/**
 * 决策选择远端项目目录后的 tab 动作：
 * - 命中同一项目（含精确组合 ID）的在线 tab：激活或补齐 localProjectId；
 * - 同 (canonicalPath, workspaceIdentity) 已有其他在线 tab 且本次带新项目 ID：复用其在线 session 创建独立 tab；
 * - 否则绑定新建立的远端连接并写入 tab。
 */
export function planRemoteProjectDialogTabOpen(params: {
  tabs: readonly RemoteProjectDialogTabLike[];
  canonicalPath: string;
  workspaceIdentity: string;
  localProjectId?: string;
}): RemoteProjectDialogTabDecision {
  const { tabs, canonicalPath, workspaceIdentity, localProjectId } = params;
  const sameScopeTabs = tabs.filter(
    (tab) =>
      tab.workspacePath === canonicalPath &&
      (tab.workspaceIdentity?.trim() || tab.workspacePath) === workspaceIdentity,
  );
  const existingWorkspaceTab = sameScopeTabs.find(
    (tab) =>
      !(isProjectCombinationId(tab.localProjectId) || isProjectCombinationId(localProjectId)) ||
      tab.localProjectId === localProjectId,
  );
  if (existingWorkspaceTab?.remoteSessionId) {
    if (localProjectId && existingWorkspaceTab.localProjectId !== localProjectId) {
      return {
        kind: "merge",
        remoteSessionId: existingWorkspaceTab.remoteSessionId,
        localProjectId,
      };
    }
    return { kind: "activate", localProjectId };
  }
  const reusableConnectedTab = sameScopeTabs.find((tab) => Boolean(tab.remoteSessionId));
  if (localProjectId && reusableConnectedTab?.remoteSessionId) {
    return {
      kind: "merge",
      remoteSessionId: reusableConnectedTab.remoteSessionId,
      localProjectId,
    };
  }
  return { kind: "bindNew", localProjectId };
}
