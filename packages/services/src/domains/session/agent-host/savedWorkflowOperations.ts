import {
  isRemoteWorkspaceIdentity,
  lcodeProtocolMethods,
  lcodeWorkflowsDeleteResultSchema,
  lcodeWorkflowsGetResultSchema,
  lcodeWorkflowsListResultSchema,
  lcodeWorkflowsMoveResultSchema,
  lcodeWorkflowsRunsResultSchema,
  lcodeWorkflowsUpdateMetaResultSchema,
  resolveWorkspaceKey,
  type LCodeSavedWorkflowScope,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import type {
  ILCodeAgentService,
  LCodeAgentSavedWorkflowTarget,
  LCodeAgentWorkspaceTarget,
} from "./lcodeAgent.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

function buildWorkspaceRef(params: LCodeAgentWorkspaceTarget): LCodeWorkspaceRef {
  return {
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
    remoteSessionId: params.remoteSessionId,
    workspaceKey: resolveWorkspaceKey(params),
  };
}

function savedWorkflowTargetHasWorkspace(
  params: LCodeAgentSavedWorkflowTarget,
): params is LCodeAgentWorkspaceTarget & { scope?: LCodeSavedWorkflowScope } {
  return typeof (params as Partial<LCodeAgentWorkspaceTarget>).workspacePath === "string";
}

function savedWorkflowScopeParam(params: LCodeAgentSavedWorkflowTarget): {
  scope?: LCodeSavedWorkflowScope;
} {
  return params.scope === undefined ? {} : { scope: params.scope };
}

function isLocalActiveWorkspaceClient(workspace: LCodeAgentWorkspaceTarget): boolean {
  return (
    !workspace.remoteSessionId &&
    !(workspace.workspaceIdentity && isRemoteWorkspaceIdentity(workspace.workspaceIdentity))
  );
}

/**
 * 已保存工作流控制面方法组。
 * 原因：设置页「已保存工作流」并发列举所有侧栏项目时，原实现逐项目调用 getReadOnlyClient，一次性为全部冷项目拉起常驻 Agent。
 * 修复依据：本地项目按传入 workspacePath 读写本机目录与共享运行库，优先复用目标项目或任一活跃本地/插件控制面进程；
 * 远端项目走 withMaintenanceClient 临时维护租约，请求结清且无常规消费者时立即回收。
 */
export function createSavedWorkflowOperations(deps: {
  findReusableLocalClient: () => {
    client: LCodeProtocolClient;
    workspace: LCodeAgentWorkspaceTarget;
  } | null;
  getExistingWorkspaceClient: (
    target: LCodeAgentWorkspaceTarget,
  ) => LCodeProtocolClient | undefined;
  getPluginManagementClient: () => Promise<{
    client: LCodeProtocolClient;
    workspace: LCodeAgentWorkspaceTarget;
  }>;
  withMaintenanceWorkspaceClient: <T>(
    target: LCodeAgentWorkspaceTarget,
    run: (client: LCodeProtocolClient) => Promise<T>,
  ) => Promise<T>;
  wireChatClient: (client: LCodeProtocolClient, target: LCodeAgentWorkspaceTarget) => void;
}): Pick<
  ILCodeAgentService,
  | "listSavedWorkflows"
  | "getSavedWorkflow"
  | "updateSavedWorkflowMeta"
  | "deleteSavedWorkflow"
  | "listSavedWorkflowRuns"
  | "moveSavedWorkflow"
> {
  async function resolveGlobalCarrier(): Promise<{
    client: LCodeProtocolClient;
    workspace: LCodeWorkspaceRef;
  }> {
    const active = deps.findReusableLocalClient();
    if (active) {
      return { client: active.client, workspace: buildWorkspaceRef(active.workspace) };
    }
    const management = await deps.getPluginManagementClient();
    return { client: management.client, workspace: buildWorkspaceRef(management.workspace) };
  }

  async function withCarrier<T>(
    params: LCodeAgentSavedWorkflowTarget,
    run: (client: LCodeProtocolClient, workspace: LCodeWorkspaceRef) => Promise<T>,
  ): Promise<T> {
    if (!savedWorkflowTargetHasWorkspace(params)) {
      const { client, workspace } = await resolveGlobalCarrier();
      return run(client, workspace);
    }
    const workspace = buildWorkspaceRef(params);
    if (isLocalActiveWorkspaceClient(params)) {
      const existing = deps.getExistingWorkspaceClient(params);
      if (existing && !existing.isDisposed) {
        deps.wireChatClient(existing, params);
        return run(existing, workspace);
      }
      const { client } = await resolveGlobalCarrier();
      return run(client, workspace);
    }
    return deps.withMaintenanceWorkspaceClient(params, (client) => {
      deps.wireChatClient(client, params);
      return run(client, workspace);
    });
  }

  return {
    listSavedWorkflows(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsList,
          { workspace, ...savedWorkflowScopeParam(params) },
          lcodeWorkflowsListResultSchema,
        ),
      );
    },
    getSavedWorkflow(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsGet,
          { workspace, name: params.name, ...savedWorkflowScopeParam(params) },
          lcodeWorkflowsGetResultSchema,
        ),
      );
    },
    updateSavedWorkflowMeta(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsUpdateMeta,
          { workspace, name: params.name, meta: params.meta, ...savedWorkflowScopeParam(params) },
          lcodeWorkflowsUpdateMetaResultSchema,
        ),
      );
    },
    deleteSavedWorkflow(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsDelete,
          { workspace, name: params.name, ...savedWorkflowScopeParam(params) },
          lcodeWorkflowsDeleteResultSchema,
        ),
      );
    },
    listSavedWorkflowRuns(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsRuns,
          {
            workspace,
            ...(params.name === undefined ? {} : { name: params.name }),
            limit: params.limit,
            ...savedWorkflowScopeParam(params),
          },
          lcodeWorkflowsRunsResultSchema,
        ),
      );
    },
    moveSavedWorkflow(params) {
      return withCarrier(params, (client, workspace) =>
        client.request(
          lcodeProtocolMethods.workflowsMove,
          { workspace, name: params.name },
          lcodeWorkflowsMoveResultSchema,
        ),
      );
    },
  };
}
