import type { IPlatformService, RemoteWorkspaceSessionEntry } from "@lcode/shared";
import { stripRemoteTargetSecrets } from "@lcode/shared";
import type { RemoteWorkspaceSession } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import {
  buildRemoteWorkspaceIdentity,
  buildRemoteWorkspaceSessionMutation,
} from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { isWorkspaceTab, type WindowTabState } from "@/features/app-shell/store/tabStore.js";
import type { BindRemoteWorkspaceSessionContextFn } from "./reconnectRemoteWorkspaceHistoryEntry.js";
import { planRemoteProjectDialogTabOpen } from "./createdRemoteProjectTarget.js";
import { matchesDeviceRoute } from "@/features/remote-connection/model/remoteDeviceRoute.js";

/**
 * 远程连接弹窗/新建远端项目选定目录后的统一落盘与 tab 激活编排。
 * 保持单一路径：支持同组合 ID 激活、同 scope 复用在线连接建立独立组合 tab，或首次绑定新连接。
 */
export async function selectRemoteWorkspaceProjectFromDialog({
  canUseRemoteWorkspace,
  sessionId,
  path,
  localWorkspacePath,
  localProjectId,
  loadingMessage,
  routeConflictMessage,
  getRemoteWorkspaceSession,
  connectionTarget,
  getWorkspaceTabs,
  resolveRemoteWorkspaceCanonicalPath,
  activateTabByPath,
  handleCancelRemoteProject,
  bindRemoteWorkspaceSessionContext,
  commitRemoteWorkspaceSessionMutation,
  getRemoteSessions,
  bindRemoteWorkspacePath,
  bindRemoteWorkspaceIdentity,
  addTab,
  onWorkspaceActivated,
  beforeWorkspaceActivated,
  refreshPinnedTasks,
  refreshTimelineTasks,
}: {
  canUseRemoteWorkspace: boolean;
  sessionId: string;
  path: string;
  localWorkspacePath?: string;
  localProjectId?: string;
  loadingMessage: string;
  routeConflictMessage: string;
  getRemoteWorkspaceSession: (sessionId: string) => RemoteWorkspaceSession | null;
  connectionTarget?: Parameters<IPlatformService["connectRemote"]>[0];
  getWorkspaceTabs: () => WindowTabState[];
  resolveRemoteWorkspaceCanonicalPath: (
    sessionId: string,
    workspacePath: string,
  ) => Promise<string>;
  activateTabByPath: (
    workspacePath: string,
    options?: { workspaceIdentity?: string; localProjectId?: string },
  ) => boolean;
  handleCancelRemoteProject: (sessionId: string) => Promise<void>;
  bindRemoteWorkspaceSessionContext: BindRemoteWorkspaceSessionContextFn;
  commitRemoteWorkspaceSessionMutation: (
    mutation: ReturnType<typeof buildRemoteWorkspaceSessionMutation>,
  ) => Promise<RemoteWorkspaceSessionEntry>;
  getRemoteSessions: () => RemoteWorkspaceSessionEntry[];
  bindRemoteWorkspacePath: (workspacePath: string, sessionId: string) => void;
  bindRemoteWorkspaceIdentity: (workspaceIdentity: string, sessionId: string) => void;
  addTab: (
    workspacePath: string,
    options?: {
      remoteSessionId?: string;
      remoteTarget?: Parameters<IPlatformService["connectRemote"]>[0];
      workspaceIdentity?: string;
      localWorkspacePath?: string;
      localProjectId?: string;
    },
  ) => void;
  onWorkspaceActivated?: (target: { workspacePath: string; workspaceIdentity: string }) => void;
  beforeWorkspaceActivated?: (target: {
    workspacePath: string;
    workspaceIdentity: string;
    localProjectId?: string;
  }) => Promise<void>;
  refreshPinnedTasks: (params: {
    sessionId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }) => Promise<void>;
  refreshTimelineTasks: (params: {
    sessionId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }) => Promise<void>;
}): Promise<void> {
  if (!canUseRemoteWorkspace) {
    throw new Error("Remote workspace is disabled in this mode");
  }

  const remoteSession = getRemoteWorkspaceSession(sessionId);
  if (!remoteSession) {
    throw new Error(loadingMessage);
  }
  const remoteTarget = connectionTarget ?? remoteSession.target;
  if (!remoteTarget) {
    // 手机 web relay 复用 remote session store 只做服务路由，没有本地可重连 target。
    // 远程历史的选目录/持久化流程必须有 target，缺失时直接阻断，避免把无 target 的桥接 session 写进历史。
    throw new Error(`远程 workspace session 缺少连接目标: ${sessionId}`);
  }

  const canonicalPath = await resolveRemoteWorkspaceCanonicalPath(sessionId, path);
  const workspaceIdentity = buildRemoteWorkspaceIdentity(canonicalPath, remoteTarget);
  // 同一个身份只能绑定一条连接。旧 tab 的显示目标可能已经过期，复用必须检查在册连接的路由。
  const currentTabs = () => {
    if (!getRemoteWorkspaceSession(sessionId)) throw new Error(loadingMessage);
    return getWorkspaceTabs()
      .filter(isWorkspaceTab)
      .filter((tab) => {
        if (!tab.remoteSessionId || tab.workspaceIdentity?.trim() !== workspaceIdentity)
          return true;
        const existing = getRemoteWorkspaceSession(tab.remoteSessionId);
        if (!existing) return false;
        if (!matchesDeviceRoute(existing.target, remoteTarget))
          throw new Error(routeConflictMessage);
        return true;
      });
  };
  // 提交导航前检查一次，异步提交期间可能发生换代，实际选用时再取最新连接。
  if (beforeWorkspaceActivated) currentTabs();
  await beforeWorkspaceActivated?.({
    workspacePath: canonicalPath,
    workspaceIdentity,
    ...(localProjectId ? { localProjectId } : {}),
  });
  // 根因：原流程忽略 localProjectId，新建同主目录远端组合项目会误激活基础项目 tab。
  // 修复依据：统一交由 planRemoteProjectDialogTabOpen 区分同项目激活、同 scope 复用连接建组合 tab 与新绑定。
  const tabDecision = planRemoteProjectDialogTabOpen({
    tabs: currentTabs(),
    canonicalPath,
    workspaceIdentity,
    localProjectId,
  });

  if (
    tabDecision.kind === "activate" &&
    activateTabByPath(canonicalPath, {
      workspaceIdentity,
      ...(tabDecision.localProjectId ? { localProjectId: tabDecision.localProjectId } : {}),
    })
  ) {
    onWorkspaceActivated?.({ workspacePath: canonicalPath, workspaceIdentity });
    await handleCancelRemoteProject(sessionId);
    return;
  }

  if (tabDecision.kind === "merge") {
    addTab(canonicalPath, {
      remoteSessionId: tabDecision.remoteSessionId,
      remoteTarget: stripRemoteTargetSecrets(remoteTarget),
      workspaceIdentity,
      localWorkspacePath,
      ...(tabDecision.localProjectId ? { localProjectId: tabDecision.localProjectId } : {}),
    });
    onWorkspaceActivated?.({ workspacePath: canonicalPath, workspaceIdentity });
    await handleCancelRemoteProject(sessionId);
    return;
  }

  // 新建连接不带 context，main/host 的 logical session descriptor 停留在连接根目录 "/"；
  // 选目录后必须先把 canonical context 绑定回 main，再提交 connected 状态与 tab。
  // bind 失败时 fail-closed：回收 session 并把错误抛回连接弹窗，不留下 descriptor 与 tab 不一致的 session。
  try {
    await bindRemoteWorkspaceSessionContext({
      sessionId,
      workspacePath: canonicalPath,
      workspaceIdentity,
    });
  } catch (error) {
    await handleCancelRemoteProject(sessionId);
    throw error;
  }

  await commitRemoteWorkspaceSessionMutation(
    buildRemoteWorkspaceSessionMutation({
      remoteSessions: getRemoteSessions(),
      workspacePath: canonicalPath,
      localWorkspacePath,
      workspaceIdentity,
      target: remoteTarget,
      lastConnectionStatus: "connected",
      touchOpenedAt: true,
    }),
  );

  bindRemoteWorkspacePath(canonicalPath, sessionId);
  bindRemoteWorkspaceIdentity(workspaceIdentity, sessionId);
  addTab(canonicalPath, {
    remoteSessionId: sessionId,
    remoteTarget: stripRemoteTargetSecrets(remoteTarget),
    workspaceIdentity,
    localWorkspacePath,
    ...(localProjectId ? { localProjectId } : {}),
  });
  // 激活回调必须紧跟 addTab，在任何列表刷新 await 之前提交同一 workspaceKey 的草稿态。
  onWorkspaceActivated?.({ workspacePath: canonicalPath, workspaceIdentity });
  await Promise.all([
    refreshPinnedTasks({
      sessionId,
      workspacePath: canonicalPath,
      workspaceIdentity,
    }),
    refreshTimelineTasks({
      sessionId,
      workspacePath: canonicalPath,
      workspaceIdentity,
    }),
  ]);
}
