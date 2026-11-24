import {
  executionSetExecutionResultSchema,
  isExecutionSetReferenceExtension,
  type ExecutionIntent,
  type LCodeAgentMcpServer,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { buildWorkspaceRef } from "./workspace.js";
import { requestProjectContextForWorkspace } from "./admission-project-context.js";
import { scopeProjectFilesystemMcpServers } from "./worktree-mcp-scope.js";
import { PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS } from "./protocol-request-deadlines.js";
type Context = Pick<LCodeProtocolAgentServerContext, "requestClient">;
export async function prepareProtocolExecutionSet(
  context: Context,
  input: {
    workspace: LCodeWorkspaceRef;
    taskId: string;
    requestId: string;
    execution: ExecutionIntent;
    mcpServers?: LCodeAgentMcpServer[];
    forkSource?: { executionSetId: string; sessionId: string };
  },
) {
  // 复用保持冻结环境，但先读取最新成员，避免恢复时被已经移除的缺失目录阻断。
  if (input.execution.environmentPolicy === "managed" && !input.execution.executionSetId)
    throw new Error(
      "Collaboration execution sets currently require the target Host's local environment; managed environments must be prepared per repository before enabling this mode",
    );
  const projectContext = input.forkSource
    ? undefined
    : await requestProjectContextForWorkspace(context, input.workspace, input.taskId);
  if (!projectContext && !input.execution.executionSetId && !input.forkSource)
    throw new Error("Save a project definition before creating a collaboration execution set");
  const resolved = await context.requestClient(
    "executionSet/prepareExecution",
    {
      ...(input.workspace.executionSetRef?.origin ?? {
        workspacePath: input.workspace.workspacePath,
        workspaceIdentity: input.workspace.workspaceIdentity,
      }),
      sessionId: input.taskId,
      requestId: input.requestId,
      ...(input.execution.recoveryVersion
        ? { recoveryVersion: input.execution.recoveryVersion }
        : {}),
      name: input.execution.taskName || projectContext?.name || "Collaboration",
      ...(projectContext ? { projectContext } : {}),
      ...(input.execution.executionSetId ? { executionSetId: input.execution.executionSetId } : {}),
      ...(input.forkSource ? { forkSource: input.forkSource } : {}),
      ...(input.execution.branchNames ? { branchNames: input.execution.branchNames } : {}),
      ...(input.execution.baseRefs
        ? { baseRefs: input.execution.baseRefs }
        : input.execution.baseRef && projectContext
          ? {
              baseRefs: Object.fromEntries(
                projectContext.members.map((member) => [member.memberId, input.execution.baseRef!]),
              ),
            }
          : {}),
    },
    executionSetExecutionResultSchema,
    { timeoutMs: PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS },
  );
  if (input.workspace.projectCombinationId &&
      resolved.context.projectId !== input.workspace.projectCombinationId)
    throw new Error("Collaboration execution belongs to another project combination");
  const workspace: LCodeWorkspaceRef = {
    ...buildWorkspaceRef(resolved.context.execution),
    ...(input.workspace.projectCombinationId
      ? { projectCombinationId: input.workspace.projectCombinationId }
      : {}),
    executionSetRef: resolved.reference,
    originWorkspacePath: resolved.reference.origin.workspacePath,
    ...(resolved.reference.origin.workspaceIdentity
      ? { originWorkspaceIdentity: resolved.reference.origin.workspaceIdentity }
      : {}),
    ...(input.workspace.remoteSessionId
      ? { remoteSessionId: input.workspace.remoteSessionId }
      : {}),
  };
  return {
    workspace,
    projectContext: resolved.context,
    mcpServers: scopeProjectFilesystemMcpServers(
      input.mcpServers,
      resolved.context.members.map((member) => member.workspacePath),
    ),
  };
}
export async function restoreProtocolExecutionSet(
  context: Context,
  reference: LCodeWorkspaceRef,
  taskId: string,
  persisted: LCodeWorkspaceRef,
  mcpServers?: LCodeAgentMcpServer[],
) {
  const ref = reference.executionSetRef!;
  if (
    reference.workspacePath !== persisted.workspacePath ||
    reference.workspaceIdentity !== persisted.workspaceIdentity
  )
    throw new Error("Persisted collaboration execution paths differ from the session storage");
  const resolved = await prepareProtocolExecutionSet(context, {
    workspace: reference,
    taskId,
    requestId: `restore:${taskId}`,
    execution: { mode: "worktree", executionSetId: ref.executionSetId },
    mcpServers,
  });
  if (!isExecutionSetReferenceExtension(ref, resolved.workspace.executionSetRef!))
    throw new Error("Persisted collaboration execution paths or bindings differ from the owner");
  // cwd 随本轮活动成员变化，持久 session 身份仍固定在原 checkout，避免历史记录迁移。
  return {
    ...resolved,
    workspace: {
      ...resolved.workspace,
      workspacePath: persisted.workspacePath,
      workspaceIdentity: persisted.workspaceIdentity,
      workspaceKey: persisted.workspaceKey,
    },
  };
}
