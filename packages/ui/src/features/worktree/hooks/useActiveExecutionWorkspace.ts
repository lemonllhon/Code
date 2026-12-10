import { useCallback, useEffect, useState } from "react";
import type { LCodeWorkspaceRef } from "@lcode/shared";
import {
  sessionPreviewScopeSchema,
  type WorktreeBinding,
  type SessionPreviewScope,
} from "@lcode/services";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import {
  acquireWorkspaceConnection,
  peekWarmWorkspaceSessionState,
} from "@/features/conversation/transport/workspaceConnectionRegistry.js";

class PreviewFailure extends Error {}

export interface ExecutionWorkspaceView {
  preview?: Extract<SessionPreviewScope, { status: "ready" }>;
  workspace?: LCodeWorkspaceRef;
  binding?: WorktreeBinding;
  error?: string;
  pending: boolean;
  retry: () => void;
}

/** Shell 只消费会话 owner 的实际目录；加载失败不将工作树操作回退到原项目。 */
export function useActiveExecutionWorkspace(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  taskId: string | null,
  remoteSessionId?: string | null,
): ExecutionWorkspaceView {
  const { intl } = useLCodeIntl();
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId,
    workspaceIdentity,
  );
  const {
    lcodeSessionService: service,
    lcodeAgentService,
    worktreeService,
    projectExecutionSetService,
  } = resolution.services;
  const scope = JSON.stringify([
    workspaceIdentity?.trim() || workspacePath,
    workspacePath,
    resolution.remoteSessionId,
    taskId,
  ]);
  const lifecycleRevision = useWorktreeLifecycleStore(
    (state) => state.revisions[workspaceIdentity?.trim() || workspacePath] ?? 0,
  );
  // Git 刷新只更新仓库快照；目录随工作树生命周期及下方共享会话恢复闸门重新验证。
  const generation = lifecycleRevision;
  const [retryRevision, setRetryRevision] = useState(0);
  const retry = useCallback(() => setRetryRevision((value) => value + 1), []);
  const [state, setState] = useState<{
    scope: string;
    generation: number;
    service?: typeof service;
    agentService?: typeof lcodeAgentService;
    worktreeService?: typeof worktreeService;
    projectExecutionSetService?: typeof projectExecutionSetService;
    preview?: ExecutionWorkspaceView["preview"];
    workspace?: LCodeWorkspaceRef;
    binding?: WorktreeBinding;
    error?: string;
  }>({ scope, generation });
  useEffect(() => {
    if (!taskId || !resolution.rpcReady) return;
    let cancelled = false;
    let attempt = 0;
    let readyKey: string | null = null;
    let watchedSet: string | undefined;
    let revision = -1;
    let subscription: { dispose(): void } | undefined;
    const owner = {
      scope,
      generation,
      service,
      agentService: lcodeAgentService,
      worktreeService,
      projectExecutionSetService,
    };
    const connection = acquireWorkspaceConnection(
      {
        workspacePath,
        workspaceIdentity,
        ...(resolution.remoteSessionId ? { remoteSessionId: resolution.remoteSessionId } : {}),
      },
      lcodeAgentService,
    );
    connection.activateRemoteService();
    const session = connection.layer.acquire(taskId);
    setState(owner);
    const observe = () => {
      const projection = session.store.getState();
      if (projection.status !== "live" || projection.syncing || !projection.snapshot) {
        // 冷会话 readSession 只读活跃 runtime；先复用聊天的恢复/就绪闸门，不能抢读后永久停在错误。
        if (readyKey !== null) {
          readyKey = null;
          attempt++;
          setState(owner);
        }
        if (projection.status === "error")
          setState({
            ...owner,
            error: intl.formatMessage({ id: "sidePane.sessionConnectionFailed" }),
          });
        return;
      }
      const nextReadyKey = JSON.stringify([
        projection.subscriptionId,
        projection.snapshot.logEpoch,
      ]);
      if (nextReadyKey === readyKey) return;
      readyKey = nextReadyKey;
      const currentAttempt = ++attempt;
      const projectedWorkspace = projection.snapshot.executionWorkspace;
      // 根因：非工作树/非集合普通会话在快照已就绪时仍先清空 workspace 再等待异步 getBinding，
      // 导致 Git 摘要短暂消失、右侧「Git 工具」卸载再弹出并触发正文列 -168px 横向跳动。
      // 修复依据：无 executionBindingId/executionSetRef 时同步发布权威目录；含工作树或集合绑定
      // 时保持原有异步验证门禁，不向未验证/失效工作树透传原项目摘要。
      const canPublishProjectedSynchronously = Boolean(
        projectedWorkspace &&
        !projectedWorkspace.executionSetRef &&
        !projectedWorkspace.executionBindingId,
      );
      if (canPublishProjectedSynchronously && projectedWorkspace) {
        setState({ ...owner, workspace: projectedWorkspace });
      } else {
        setState(owner);
      }
      void (async () => {
        // live 只保证投影就绪，冷 child 没有可执行 record。优先读同代权威目录，
        // 避免 readSession 的 inactiveSession 将正常历史误判为不可用；旧 CLI 仍兼容原入口。
        const [execution, binding] = await Promise.allSettled([
          projectedWorkspace
            ? Promise.resolve(projectedWorkspace)
            : service
                .readSession({
                  workspacePath,
                  workspaceIdentity,
                  sessionId: taskId,
                  messageLimit: 1,
                })
                .then((snapshot) => snapshot.session.workspace),
          worktreeService?.getBinding({ workspacePath, workspaceIdentity, taskId }) ??
            Promise.resolve(null),
        ]);
        if (cancelled || currentAttempt !== attempt) return;
        if (execution.status === "rejected")
          throw new PreviewFailure(intl.formatMessage({ id: "sidePane.sessionDirectoryFailed" }));
        let workspace = execution.value;
        let preview: ExecutionWorkspaceView["preview"];
        if (workspace.executionSetRef) {
          if (!projectExecutionSetService)
            throw new PreviewFailure(intl.formatMessage({ id: "sidePane.setUnavailable" }));
          const reference = workspace.executionSetRef;
          const target = { ...reference.origin, executionSetId: reference.executionSetId };
          if (
            (await projectExecutionSetService.capabilities()).sessionPreviewScope &&
            projectExecutionSetService.getSessionPreviewScope
          ) {
            if (cancelled || currentAttempt !== attempt) return;
            if (watchedSet !== reference.executionSetId) {
              subscription?.dispose();
              watchedSet = reference.executionSetId;
              revision = -1;
              subscription = projectExecutionSetService.onDidChange((change) => {
                if (cancelled || change.id !== watchedSet || change.revision <= revision) return;
                revision = change.revision;
                readyKey = null;
                observe();
              });
            }
            const result = sessionPreviewScopeSchema.parse(
              await projectExecutionSetService.getSessionPreviewScope({
                ...target,
                reference,
                sessionId: taskId,
              }),
            );
            if (cancelled || currentAttempt !== attempt) return;
            if (result.status !== "ready") {
              if (result.status === "unavailable" && result.member)
                throw new PreviewFailure(
                  intl.formatMessage(
                    { id: "sidePane.memberUnavailable" },
                    { member: result.member },
                  ),
                );
              throw new PreviewFailure(
                intl.formatMessage({
                  id:
                    result.status === "unavailable"
                      ? "sidePane.setUnavailable"
                      : "sidePane.sessionScopeLost",
                }),
              );
            }
            revision = result.revision;
            preview = result;
            workspace = {
              ...workspace,
              workspacePath: result.execution.workspacePath,
              workspaceIdentity: result.execution.workspaceIdentity,
            };
          } else {
            const [set, repositories] = await Promise.all([
              projectExecutionSetService.get(target),
              projectExecutionSetService.bindings(target),
            ]);
            if (
              set?.status !== "ready" ||
              reference.bindings.some(
                (expected) =>
                  !repositories.some(
                    (view) =>
                      view.binding?.id === expected.bindingId &&
                      view.binding.status === "ready" &&
                      !view.error &&
                      (view.binding.workspaceIdentity?.trim() || view.binding.workspacePath) ===
                        (expected.workspaceIdentity?.trim() || expected.workspacePath),
                  ),
              )
            )
              throw new PreviewFailure(intl.formatMessage({ id: "sidePane.setUnavailable" }));
          }
          if (cancelled || currentAttempt !== attempt) return;
        }
        if (
          workspace.executionBindingId &&
          (binding.status === "rejected" || !binding.value || binding.value.status !== "ready")
        )
          throw new PreviewFailure(intl.formatMessage({ id: "sidePane.setUnavailable" }));
        setState({
          ...owner,
          workspace,
          preview,
          ...(binding.status === "fulfilled" && binding.value ? { binding: binding.value } : {}),
        });
      })().catch((error: unknown) => {
        // 会话、Host、恢复代次或生命周期变化后，迟到的成功和失败都没有回写当前目录的权限。
        if (!cancelled && currentAttempt === attempt)
          setState({
            ...owner,
            error:
              error instanceof PreviewFailure
                ? error.message
                : intl.formatMessage({ id: "sidePane.executionFailed" }),
          });
      });
    };
    const unsubscribe = session.store.subscribe(observe);
    if (retryRevision > 0 && session.store.getState().status === "error")
      void session.store.retry();
    observe();
    return () => {
      cancelled = true;
      subscription?.dispose();
      unsubscribe();
      session.release();
      connection.release();
    };
  }, [
    service,
    lcodeAgentService,
    worktreeService,
    projectExecutionSetService,
    workspacePath,
    workspaceIdentity,
    taskId,
    resolution.remoteSessionId,
    resolution.rpcReady,
    scope,
    generation,
    retryRevision,
    intl,
  ]);
  if (!taskId)
    return {
      workspace: {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      } as LCodeWorkspaceRef,
      binding: undefined,
      pending: false,
      retry,
    };
  // 相同路径的远端 attachment / service 换代也属于 owner 切换，旧结果不能短暂冒充新目录。
  if (
    state.scope === scope &&
    state.generation === generation &&
    resolution.rpcReady &&
    state.service === service &&
    state.agentService === lcodeAgentService &&
    state.worktreeService === worktreeService &&
    state.projectExecutionSetService === projectExecutionSetService
  ) {
    return { ...state, pending: !state.workspace && !state.error, retry };
  }
  if (resolution.rpcReady) {
    const warmProjection = peekWarmWorkspaceSessionState(
      {
        workspacePath,
        workspaceIdentity,
        ...(resolution.remoteSessionId ? { remoteSessionId: resolution.remoteSessionId } : {}),
      },
      lcodeAgentService,
      taskId,
    );
    const warmWorkspace =
      warmProjection?.status === "live" && !warmProjection.syncing
        ? warmProjection.snapshot?.executionWorkspace
        : undefined;
    if (warmWorkspace && !warmWorkspace.executionSetRef && !warmWorkspace.executionBindingId) {
      return { workspace: warmWorkspace, binding: undefined, pending: false, retry };
    }
  }
  return { workspace: undefined, binding: undefined, pending: true, retry };
}
