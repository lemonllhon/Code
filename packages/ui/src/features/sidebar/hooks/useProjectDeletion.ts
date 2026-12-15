import { useRef, useState } from "react";
import {
  buildRemoteWorkspaceIdentity,
  createUuid,
  findProjectDefinition,
  isProjectCombinationId,
  projectDefinitionKey,
  sidebarEntryKey,
  type LocalProjectRemoveRequest,
} from "@lcode/shared";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { resolveWorkspaceServices } from "@/features/app-shell/model/workspaceServiceResolver.js";
import {
  ProjectDeletionHostUnavailableError,
  resolveProjectDeletionServices,
} from "./projectDeletionServices.js";
import type { DesktopWorkspaceReconnect } from "@/features/remote-connection/hooks/windowWorkspaceReconnect.js";
import { useRemoteWorkspaceSessionStore } from "@/features/remote-connection/store/remoteWorkspaceSessionStore.js";
import { useSettings } from "@/shared/hooks/useSettingService.js";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useSidebarOrganization } from "./useSidebarOrganization.js";
import { useTabStoreApi } from "@/features/app-shell/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/features/app-shell/store/tabStore.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import {
  getProjectSourceKind,
  type WorkspaceProjectMenuTab,
} from "@/features/sidebar/workspaceProjectMenu.js";
import { invalidateTaskQueryCacheByScopes } from "@/features/sidebar/store/taskQueryCacheStore.js";
import {
  closeCrossWorkspacePanesForWorkspaceKey,
  releaseWorkspaceRuntimeAfterProjectRemoval,
} from "@/features/app-shell/model/workspaceRuntimeRelease.js";
import { evictWorkspaceConnection } from "@/features/conversation/transport/workspaceConnectionRegistry.js";
import { isRemoteWorkspaceDisconnectedError } from "@/features/remote-connection/model/remoteWorkspaceServiceError.js";
import { logger } from "@/shared/lib/logger.js";
import { toast } from "@/components/ui/toast.js";

interface ProjectDeletionCallbacks {
  onRemoveLocalProject?: (request: LocalProjectRemoveRequest) => Promise<void>;
  onRemoveRemoteProject?: (key: string) => Promise<void>;
  onReconnectRemoteWorkspace?: DesktopWorkspaceReconnect;
  forgetCommittedWorkspaceHistory?: (key: string) => Promise<void>;
}

export type RemoteDeletionStage =
  | { name: "connectingRemote"; cancel: () => void }
  | { name: "checkingRemote" | "deletingRemote" | "finishingRemote" };

interface DeletionOptions {
  archived?: boolean;
  fromManagement?: boolean;
  recordsOnly?: boolean;
  onStage?: (stage: RemoteDeletionStage) => void;
}

/** 两处入口各自确认，再共用同一清理流程和身份门禁。 */
export function useProjectDeletionCommand(callbacks: ProjectDeletionCallbacks = {}) {
  const base = useBaseWorkspaceServices();
  const { mutateProject } = useSettings(base);
  const text = useSidebarText();
  const tabs = useTabStoreApi();
  const organization = useSidebarOrganization();
  return async (
    target: WorkspaceProjectMenuTab,
    { archived = false, fromManagement = false, recordsOnly, onStage }: DeletionOptions = {},
  ) => {
    const workspaceIdentity =
      target.workspaceIdentity?.trim() ||
      (target.remoteTarget
        ? buildRemoteWorkspaceIdentity(target.workspacePath, target.remoteTarget)
        : undefined);
    const isRemoteTarget = Boolean(
      workspaceIdentity || target.remoteSessionId || target.remoteTarget,
    );
    const combinationId = isProjectCombinationId(target.localProjectId)
      ? target.localProjectId
      : undefined;
    const scope = {
      workspacePath: target.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
    };
    const readConfirmedProject = async () => {
      const settings = await base.settingService.get();
      const projects = settings.projectDefinitions?.projects ?? settings.localProjects;
      const project = findProjectDefinition(
        projects,
        scope.workspacePath,
        workspaceIdentity,
        target.localProjectId,
      );
      // 已确认的登记项被移除或旧目录被登记成另一项目时，按路径清理会误删后继项目的会话。
      if (
        (target.localProjectId && !project) ||
        (fromManagement && !target.localProjectId && project) ||
        (archived && !project?.archivedAt)
      )
        throw new Error(text("projectActionFailed"));
      const sourceKey = projectDefinitionKey({
        primaryFolderPath: scope.workspacePath,
        workspaceIdentity,
      });
      if (
        !combinationId &&
        projects.some(
          (other) => other.id !== project?.id && projectDefinitionKey(other) === sourceKey,
        )
      )
        throw new Error(text("deleteSharedProject"));
      return project;
    };
    let project = await readConfirmedProject();
    // 混合基础项目若使用本机目录为主入口，旧会话没有独立的项目归属，按目录清理会波及纯本机使用。
    const preservesLocalWorkspace =
      !isRemoteTarget && !combinationId && project && getProjectSourceKind(project) === "mixed";
    let services: Awaited<ReturnType<typeof resolveProjectDeletionServices>> | undefined;
    let remoteUnavailable = false;
    if (recordsOnly) {
      // 离线项目完整删除可能需要重新部署整个远端运行时。仅移除登记时跳过连接，复查实时绑定以免绕过在线门禁。
      if (
        !fromManagement ||
        !workspaceIdentity ||
        resolveWorkspaceServices(scope, base, useRemoteWorkspaceSessionStore.getState())
      )
        throw new Error(text("projectActionFailed"));
    } else if (!preservesLocalWorkspace) {
      try {
        // 重连归窗口所有，取消只终止本次删除的准入。迟到的连接结果不可触发远端清理或离线回退。
        const cancelled = Promise.withResolvers<undefined>();
        const resolving = resolveProjectDeletionServices(
          { ...target, workspaceIdentity },
          base,
          useRemoteWorkspaceSessionStore.getState,
          callbacks.onReconnectRemoteWorkspace
            ? async (key, options) => {
                onStage?.({ name: "connectingRemote", cancel: () => cancelled.resolve(undefined) });
                // 中文依据：关闭标签页后的项目仍在注册表；重连 owner 需要原 identity 的窗口入口。
                tabs.getState().ensureWorkspaceTab(target.workspacePath, {
                  workspaceIdentity,
                  remoteTarget: target.remoteTarget,
                  localProjectId: target.localProjectId,
                });
                await callbacks.onReconnectRemoteWorkspace!(key, options);
              }
            : undefined,
          text("deleteProjectOffline"),
        );
        services = await Promise.race([resolving, cancelled.promise]);
        if (!services) return "cancelled";
        if (isRemoteTarget) onStage?.({ name: "checkingRemote" });
        // 中文依据：确认框打开期间依赖可能改变，不能只信任菜单的旧禁用态；归档项也走同一门禁。
        if (!services.worktreeService) throw new Error(text("deleteProjectUpgrade"));
        const bindings = await services.worktreeService.list(scope);
        if (
          bindings.some(
            (binding) =>
              binding.status !== "deleted" &&
              (!combinationId || binding.projectId === combinationId),
          )
        )
          throw new Error(text("activeBinding"));
        const setService = services.projectExecutionSetService;
        if (setService && (await setService.capabilities()).protocolVersion === 1) {
          const sets = await setService.list(scope);
          if (
            sets.some((set) =>
              combinationId
                ? set.projectContext.projectId === combinationId
                : set.status !== "archived",
            )
          )
            throw new Error(text("activeExecutionSet"));
        }
        const latestProject = await readConfirmedProject();
        if (latestProject?.id !== project?.id || latestProject?.revision !== project?.revision)
          throw new Error(text("projectActionFailed"));
        project = latestProject;
        if (typeof services.lcodeTaskService.deleteWorkspaceTasks !== "function")
          throw new Error(text("deleteProjectUpgrade"));
        if (isRemoteTarget) onStage?.({ name: "deletingRemote" });
        await services.lcodeTaskService.deleteWorkspaceTasks({
          ...scope,
          ...(combinationId ? { projectCombinationId: combinationId } : {}),
        });
      } catch (error) {
        // 断连时仅提交登记移除。连接失败不能把会话清理转给本机 Host；业务错误也不能当成断连。
        if (
          !fromManagement ||
          !workspaceIdentity ||
          !(
            error instanceof ProjectDeletionHostUnavailableError ||
            isRemoteWorkspaceDisconnectedError(error)
          )
        )
          throw error;
        project = await readConfirmedProject();
        services = undefined;
        remoteUnavailable = true;
      }
    }
    if (isRemoteTarget) onStage?.({ name: "finishingRemote" });
    if (!combinationId && services && isRemoteTarget && callbacks.onRemoveRemoteProject) {
      await callbacks.onRemoveRemoteProject(scope.workspaceIdentity || scope.workspacePath);
    } else if (!combinationId && services && !isRemoteTarget && callbacks.onRemoveLocalProject) {
      await callbacks.onRemoveLocalProject({
        workspacePath: scope.workspacePath,
        ...(project ? { projectId: project.id } : {}),
      });
    } else {
      const result = await mutateProject({
        type: "remove",
        operationId: createUuid(),
        projectId: project?.id ?? createUuid(),
        expectedRevision: project?.revision ?? (project ? 0 : null),
        workspace: scope,
      });
      if (result.status !== "applied")
        throw new Error(result.reason ?? text("projectActionFailed"));
      if (!combinationId && workspaceIdentity) {
        // 项目和复原记录已由设置提交。窗口同步失败不能把已完成项作为可重试的删除。
        try {
          await callbacks.forgetCommittedWorkspaceHistory?.(workspaceIdentity);
        } catch (error) {
          logger.warn("[useProjectDeletion] 刷新已删除项目的远程窗口历史失败", { error });
        }
      }
    }
    const key = scope.workspaceIdentity?.trim() || scope.workspacePath;
    const projectOnlyId = combinationId || (preservesLocalWorkspace ? project?.id : undefined);
    // 关闭最后一个远端标签会拆除 RPC 端口。先等原连接释放完成，避免在已销毁的端口上等待回执。
    if (fromManagement && workspaceIdentity && services && !projectOnlyId) {
      await releaseWorkspaceRuntimeAfterProjectRemoval({
        tab: scope,
        lcodeTaskService: services.lcodeTaskService,
      });
    }
    for (const tab of tabs.getState().tabs)
      if (
        isWorkspaceTab(tab) &&
        (tab.workspaceIdentity?.trim() || tab.workspacePath) === key &&
        (!projectOnlyId || tab.localProjectId === projectOnlyId)
      )
        tabs.getState().closeTab(tab.id);
    const references = [
      ...(organization?.snapshot.sections.flatMap((section) => section.entries) ?? []),
      ...(organization?.snapshot.rootOrders ?? []),
    ].filter((entry) => {
      const origin =
        entry.kind === "project" ? entry : entry.kind === "task" ? entry.workspace : entry.origin;
      return (
        (origin.workspaceIdentity?.trim() || origin.workspacePath) === key &&
        (!projectOnlyId || (entry.kind === "project" && entry.localProjectId === projectOnlyId))
      );
    });
    if (references.length)
      await organization?.run(
        [
          {
            type: "forget",
            entries: [
              ...new Map(references.map((entry) => [sidebarEntryKey(entry), entry])).values(),
            ],
          },
        ],
        { reconcile: true },
      );
    if (!preservesLocalWorkspace) invalidateTaskQueryCacheByScopes([scope]);
    if (!projectOnlyId && !services) {
      closeCrossWorkspacePanesForWorkspaceKey(key);
      evictWorkspaceConnection(scope);
    }
    if (!projectOnlyId && services && !(fromManagement && workspaceIdentity)) {
      await releaseWorkspaceRuntimeAfterProjectRemoval({
        tab: scope,
        lcodeTaskService: services.lcodeTaskService,
      });
    }
    return remoteUnavailable;
  };
}

export function useProjectDeletion(
  target: WorkspaceProjectMenuTab,
  callbacks: ProjectDeletionCallbacks & { archived?: boolean } = {},
) {
  const deleteConfirmedProject = useProjectDeletionCommand(callbacks);
  const confirm = useConfirmDialog();
  const text = useSidebarText();
  const pending = useRef(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string>();
  const run = async () => {
    if (pending.current) return;
    pending.current = true;
    setDeleting(true);
    setErrorMessage(undefined);
    try {
      const confirmed = await confirm({
        title: text("deleteProject"),
        description: text(
          target.projectSourceKind === "mixed"
            ? "deleteMixedProjectHint"
            : isProjectCombinationId(target.localProjectId)
              ? "deleteProjectCombinationHint"
              : "deleteProjectHint",
        ),
        confirmLabel: text("deleteProjectConfirm"),
        cancelLabel: text("cancel"),
        confirmVariant: "destructive",
      });
      if (confirmed) await deleteConfirmedProject(target, { archived: callbacks.archived });
    } catch (error) {
      logger.error("[useProjectDeletion] 删除项目失败", { error });
      const message = error instanceof Error ? error.message : String(error);
      if (callbacks.archived) setErrorMessage(message);
      else toast(`${text("projectActionFailed")} ${message}`, { variant: "warning" });
    } finally {
      pending.current = false;
      setDeleting(false);
    }
  };
  return { deleting, deleteProject: run, errorMessage };
}
