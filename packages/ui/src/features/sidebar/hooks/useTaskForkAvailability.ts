import { useEffect, useState } from "react";
import {
  executionSetRepositoryPlans,
  replaceRemoteWorkspaceIdentityPath,
  type LCodeTaskMeta,
} from "@lcode/shared";
import type { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";

/** 树行和会话菜单共用所属 Host 的门禁；UI 不推断 Git 能力或重建绑定事实。 */
export function useTaskForkAvailability(
  task: Pick<
    LCodeTaskMeta,
    "workspacePath" | "workspaceIdentity" | "executionBindingId" | "executionSetRef"
  > & { taskId?: string },
  resolved: ReturnType<typeof useWorkspaceServicesResolution>,
  enabled: boolean,
) {
  const { workspacePath, workspaceIdentity, taskId, executionBindingId, executionSetRef } = task;
  const { services, rpcReady } = resolved;
  const revision = useWorktreeLifecycleStore((state) =>
    enabled ? (state.revisions[workspaceIdentity?.trim() || workspacePath] ?? 0) : 0,
  );
  const scope = JSON.stringify([
    workspaceIdentity?.trim() || workspacePath,
    workspacePath,
    resolved.remoteSessionId,
    taskId,
    executionBindingId,
    executionSetRef,
    revision,
  ]);
  const [state, setState] = useState<{
    scope: string;
    services: typeof services;
    same: boolean;
    canCreate: boolean;
  }>();
  useEffect(() => {
    let active = true;
    setState(undefined);
    if (!enabled || !rpcReady || !services.worktreeService) return;
    const target = { workspacePath, workspaceIdentity };
    const worktrees = services.worktreeService;
    if (executionSetRef) {
      const owner = services.projectExecutionSetService;
      if (owner)
        void owner
          .get({ ...executionSetRef.origin, executionSetId: executionSetRef.executionSetId })
          .then(async (snapshot) => {
            if (!active) return;
            const same = snapshot?.status === "ready";
            setState({ scope, services, same, canCreate: false });
            if (!same) return;
            // ready 描述已有目录；独立分叉还要能在本次活动成员仓库里各建一个工作树。
            const repositories = executionSetRepositoryPlans(snapshot);
            for (const repository of repositories) {
              const path = repository.repositoryRoot;
              const identity = snapshot.origin.workspaceIdentity
                ? replaceRemoteWorkspaceIdentityPath(snapshot.origin.workspaceIdentity, path)
                : undefined;
              if (snapshot.origin.workspaceIdentity && !identity) return;
              const capabilities = await worktrees.getCapabilities({
                workspacePath: path,
                workspaceIdentity: identity ?? undefined,
              });
              if (!active || !capabilities.create) return;
            }
            if (repositories.length) setState({ scope, services, same, canCreate: true });
          })
          .catch(() => {
            // 成员能力查询失败时保留已确认的同目录分叉。
          });
      return () => {
        active = false;
      };
    }
    // 能力与绑定可并行读取；归档树的原项目依旧是 Git 仓库，单看 create 会错误放行。
    void Promise.allSettled([
      services.worktreeService.getCapabilities(target),
      executionBindingId && taskId
        ? services.worktreeService.getBinding({ ...target, taskId })
        : Promise.resolve(null),
    ]).then(([capabilities, binding]) => {
      if (!active) return;
      const same =
        !executionBindingId ||
        (binding.status === "fulfilled" &&
          binding.value?.id === executionBindingId &&
          binding.value.status === "ready");
      setState({
        scope,
        services,
        same,
        canCreate: capabilities.status === "fulfilled" && capabilities.value.create,
      });
    });
    return () => {
      active = false;
    };
  }, [
    enabled,
    rpcReady,
    services,
    scope,
    workspacePath,
    workspaceIdentity,
    taskId,
    executionBindingId,
    executionSetRef,
  ]);
  // 切换 scope/连接后，旧请求即使成功也不能短暂启用新目标的菜单。
  const current =
    enabled && rpcReady && state?.scope === scope && state.services === services
      ? state
      : undefined;
  return {
    same:
      Boolean(taskId) &&
      enabled &&
      rpcReady &&
      (!(executionBindingId || executionSetRef) || (current?.same ?? false)),
    worktree: Boolean(taskId && current?.same && current.canCreate),
    canCreate: current?.canCreate === true,
  };
}
