import {
  lcodeProtocolMethods,
  runtimeEnvironmentCapabilitiesResultSchema,
  runtimeEnvironmentRetainSessionResultSchema,
  type LCodeWorkspaceRef,
  type RuntimeEnvironmentAction,
} from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { PROTOCOL_METADATA_REQUEST_TIMEOUT_MS } from "./protocol-request-deadlines.js";

const MANAGED_ENVIRONMENT_PROTOCOL_VERSION = 1;
const MANAGED_EXECUTION_ACTIONS: readonly RuntimeEnvironmentAction[] = [
  "prepare",
  "resolveContext",
  "retainSession",
  "releaseConsumer",
];

/** 托管执行由目标 Host 提供；在创建 checkout 前统一验证首次发送和新树分叉。 */
export async function requireManagedEnvironment(
  context: Pick<LCodeProtocolAgentServerContext, "requestClient">,
  origin: Pick<LCodeWorkspaceRef, "workspacePath" | "workspaceIdentity">,
): Promise<void> {
  const { capabilities } = await context.requestClient(
    lcodeProtocolMethods.runtimeEnvironmentCapabilities,
    {
      workspacePath: origin.workspacePath,
      ...(origin.workspaceIdentity ? { workspaceIdentity: origin.workspaceIdentity } : {}),
    },
    runtimeEnvironmentCapabilitiesResultSchema,
    { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
  );
  if (
    !capabilities.managedEnvironments ||
    capabilities.protocolVersion !== MANAGED_ENVIRONMENT_PROTOCOL_VERSION ||
    MANAGED_EXECUTION_ACTIONS.some((action) => !capabilities.actions?.includes(action))
  )
    throw new Error(
      `Host managed runtime environment capability unavailable: ${capabilities.missingReason ?? "protocol or required actions missing"}`,
    );
}

/** 会话持久引用与运行进程引用分开；关闭 app 不能释放这里的引用。 */
export async function retainRuntimeEnvironmentSession(
  context: Pick<LCodeProtocolAgentServerContext, "requestClient">,
  workspace: LCodeWorkspaceRef,
  sessionId: string,
): Promise<void> {
  if (!workspace.environmentRef) return;
  if (!workspace.executionBindingId) throw new Error("Managed session has no worktree binding");
  await context.requestClient(
    lcodeProtocolMethods.runtimeEnvironmentRetainSession,
    {
      workspacePath: workspace.workspacePath,
      ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
      ...(workspace.remoteSessionId ? { remoteSessionId: workspace.remoteSessionId } : {}),
      executionBindingId: workspace.executionBindingId,
      sessionId,
      environmentRef: workspace.environmentRef,
    },
    runtimeEnvironmentRetainSessionResultSchema,
    { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
  );
}
