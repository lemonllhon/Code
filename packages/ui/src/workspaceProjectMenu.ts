import {
  projectMemberWorkspaceIdentity,
  type ProjectDefinition,
  type RemoteTarget,
  type WorkspacePurpose,
} from "@lcode/shared";
import { isWorkspaceReferenceForLocalProject } from "./localProjectLifecycle.js";

export type ProjectSourceKind = "local" | "remote" | "mixed";

export function getProjectSourceKind(
  project: Pick<ProjectDefinition, "members" | "workspaceIdentity">,
): ProjectSourceKind {
  // 中文依据：origin 只标识项目锚点，不能代表混合项目的全部设备；各入口从同一成员定义派生图标。
  const environments = new Set(
    project.members?.map((member) =>
      projectMemberWorkspaceIdentity(member, project.workspaceIdentity) ? "remote" : "local",
    ) ?? [project.workspaceIdentity ? "remote" : "local"],
  );
  return environments.size > 1 ? "mixed" : environments.has("remote") ? "remote" : "local";
}

export interface WorkspaceProjectMenuTab {
  workspacePath: string;
  label: string;
  remoteSessionId?: string;
  remoteTarget?: RemoteTarget;
  workspaceIdentity?: string;
  workspacePurpose?: WorkspacePurpose;
  localProjectId?: string;
  projectSourceKind?: ProjectSourceKind;
  archivedAt?: number;
}

export function buildWorkspaceProjectMenuTabs({
  localProjects,
  workspaceTabs,
  includeArchived = false,
}: {
  localProjects: readonly ProjectDefinition[];
  workspaceTabs: readonly WorkspaceProjectMenuTab[];
  includeArchived?: boolean;
}): WorkspaceProjectMenuTab[] {
  const explicitProjectTabs = localProjects
    .filter((project) => includeArchived || !project.archivedAt)
    .map((project) => {
      const openedTab = workspaceTabs.find((tab) => {
        if (tab.workspacePurpose === "conversation") {
          return false;
        }
        return isWorkspaceReferenceForLocalProject(project, tab);
      });
      // 启动门禁、延迟恢复或关闭 tab 不代表项目已删除；菜单始终从注册表投影。
      return {
        ...(openedTab ?? {
          workspacePath: project.primaryFolderPath,
          label: project.name,
          workspacePurpose: "project" as const,
        }),
        workspacePath: project.primaryFolderPath,
        label: project.name,
        localProjectId: project.id,
        ...(project.archivedAt ? { archivedAt: project.archivedAt } : {}),
        ...(project.workspaceIdentity ? { workspaceIdentity: project.workspaceIdentity } : {}),
        projectSourceKind: getProjectSourceKind(project),
      };
    });
  const remainingTabs = workspaceTabs.filter((tab) => {
    if (tab.workspacePurpose === "conversation") {
      return false;
    }
    return !localProjects.some((project) => isWorkspaceReferenceForLocalProject(project, tab));
  });
  return [...explicitProjectTabs, ...remainingTabs];
}

/**
 * 判断工作区菜单项是否应保留在新建会话空态下拉中：
 * - 已注册项目（projectDefinitions）选择后会走统一草稿准备自动建连，始终保留；
 * - 已在线连接（tab.remoteSessionId 或 session store 绑定）的远程工作区保留；
 * - 仅排除未注册且断连的旧式临时远程 tab。
 */
export function isWorkspaceMenuTabVisibleInEmptyState(
  workspaceTab: WorkspaceProjectMenuTab,
  resolvedRemoteSessionId?: string,
): boolean {
  const isRemote = Boolean(
    workspaceTab.workspaceIdentity?.trim() ||
    workspaceTab.remoteSessionId?.trim() ||
    workspaceTab.remoteTarget,
  );
  if (!isRemote) return true;
  if (workspaceTab.localProjectId) return true;
  return Boolean(workspaceTab.remoteSessionId?.trim() || resolvedRemoteSessionId?.trim());
}
