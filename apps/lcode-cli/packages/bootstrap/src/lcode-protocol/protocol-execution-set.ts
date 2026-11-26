import {
  executionSetExecutionResultSchema,
  executionSetRecoveryFaultSchema,
  isExecutionSetReferenceExtension,
  lcodeWorkspaceRefSchema,
  type ExecutionIntent,
  type LCodeAgentMcpServer,
  type LCodeWorkspaceRef,
  type ProjectContextSnapshot,
} from "@lcode/shared";
import type { SessionId } from "@lcode/contracts";
import { ProtocolRequestError, type LCodeProtocolAgentServerContext } from "./server-types.js";
import { buildWorkspaceRef, WORKTREE_BINDING_ENTRY } from "./workspace.js";
import { requestProjectContextForWorkspace } from "./admission-project-context.js";
import { scopeProjectFilesystemMcpServers } from "./worktree-mcp-scope.js";
import {
  PROTOCOL_METADATA_REQUEST_TIMEOUT_MS,
  PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS,
} from "./protocol-request-deadlines.js";
type Context = Pick<LCodeProtocolAgentServerContext, "requestClient">;
type RestoreContext = Context & Pick<LCodeProtocolAgentServerContext, "deps">;
type PrepareSetInput = {
  workspace: LCodeWorkspaceRef;
  taskId: string;
  requestId: string;
  execution: ExecutionIntent;
  mcpServers?: LCodeAgentMcpServer[];
  forkSource?: { executionSetId: string; sessionId: string };
};
export async function prepareProtocolExecutionSet(context: Context, input: PrepareSetInput) {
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
  return executeSetPreparation(context, input, projectContext);
}

async function executeSetPreparation(
  context: Context,
  input: PrepareSetInput,
  projectContext: ProjectContextSnapshot | undefined,
) {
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
  if (
    input.workspace.projectCombinationId &&
    resolved.context.projectId !== input.workspace.projectCombinationId
  )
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
  context: RestoreContext,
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
  const projectContext = await resolveRestoredSetProject(context, reference, taskId);
  const resolved = await executeSetPreparation(
    context,
    {
      workspace: reference,
      taskId,
      requestId: `restore:${taskId}`,
      execution: { mode: "worktree", executionSetId: ref.executionSetId },
      mcpServers,
    },
    projectContext,
  );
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

async function resolveRestoredSetProject(
  context: RestoreContext,
  reference: LCodeWorkspaceRef,
  taskId: string,
): Promise<ProjectContextSnapshot | undefined> {
  const store = context.deps.sessionStore;
  const visited = new Set([taskId]);
  const referenceSet = reference.executionSetRef!;
  let sessionId = taskId;
  let workspace = reference;
  let missingAttachment: unknown;
  let project: ProjectContextSnapshot | undefined;
  for (;;) {
    try {
      project = await requestProjectContextForWorkspace(context, workspace, sessionId);
      break;
    } catch (error) {
      const fault = executionSetRecoveryFaultSchema.safeParse(
        error instanceof ProtocolRequestError ? error.data : undefined,
      );
      if (
        !workspace.bindingOwnerTaskId ||
        !fault.success ||
        !fault.data.missingSessionAttachment ||
        !store
      )
        throw error;
      missingAttachment ??= error;
    }

    const child = await store.getSession(sessionId as SessionId);
    const parentId = child?.parentID;
    if (!parentId || visited.has(parentId)) throw missingAttachment;
    const [parent, entries] = await Promise.all([
      store.getSession(parentId),
      store.sessionEntries?.({ sessionID: parentId, type: WORKTREE_BINDING_ENTRY }),
    ]);
    const parsed = lcodeWorkspaceRefSchema.safeParse(entries?.at(-1)?.data);
    if (!parent || !parsed.success) throw missingAttachment;
    const parentWorkspace = parsed.data;
    const parentSet = parentWorkspace.executionSetRef;
    if (
      !parentSet ||
      (workspace.bindingOwnerTaskId !== parentId &&
        workspace.bindingOwnerTaskId !== parentWorkspace.bindingOwnerTaskId) ||
      parentWorkspace.workspacePath !== reference.workspacePath ||
      parentWorkspace.workspaceIdentity !== reference.workspaceIdentity ||
      (parent.path ?? parent.directory) !== parentWorkspace.workspacePath ||
      parent.workspaceID !== parentWorkspace.workspaceIdentity ||
      (!isExecutionSetReferenceExtension(referenceSet, parentSet) &&
        !isExecutionSetReferenceExtension(parentSet, referenceSet))
    )
      throw missingAttachment;
    visited.add(parentId);
    sessionId = parentId;
    workspace = parentWorkspace;
  }
  if (sessionId !== taskId) {
    // 父链证明继承关系，当前 Host 证明真实绑定；两者都成功才允许登记子会话。
    const resolved = await context.requestClient(
      "executionSet/resolveExecution",
      { ...referenceSet.origin, executionSetId: referenceSet.executionSetId, sessionId },
      executionSetExecutionResultSchema,
      { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
    );
    if (!isExecutionSetReferenceExtension(referenceSet, resolved.reference))
      throw missingAttachment;
  }
  return project;
}
