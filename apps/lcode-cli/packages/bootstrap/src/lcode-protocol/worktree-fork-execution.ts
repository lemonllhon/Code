import {
  lcodeProtocolMethods,
  runtimeEnvironmentReferenceSchema,
  worktreeExecutionBindingSchema,
  worktreeGetBindingResultSchema,
} from "@lcode/shared";
import { createSessionId } from "@lcode/contracts";
import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";
import { buildWorkspaceRef } from "./workspace.js";
import {
  PROTOCOL_METADATA_REQUEST_TIMEOUT_MS,
  PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS,
} from "./protocol-request-deadlines.js";
import { filesystemMcpRoots, remapFilesystemMcpServers } from "./worktree-mcp-scope.js";
import {
  requireManagedEnvironment,
  retainRuntimeEnvironmentSession,
} from "./runtime-environment-session.js";
import { summarizeWorktreeTaskName } from "./worktree-task-name.js";
import { prepareProtocolExecutionSet } from "./protocol-execution-set.js";

function assertForkSourceIdle(record: LCodeProtocolSessionRecord) {
  if (record.activeAbortController && !record.activeAbortController.signal.aborted)
    throw new Error("Fork source is busy; wait until file writers finish");
}

export async function prepareForkWorktree(
  context: LCodeProtocolAgentServerContext,
  record: LCodeProtocolSessionRecord,
  commandId: string,
) {
  assertForkSourceIdle(record);
  const source = record.workspace;
  const origin = {
    workspacePath: source.originWorkspacePath ?? source.workspacePath,
    workspaceIdentity: source.originWorkspaceIdentity ?? source.workspaceIdentity,
  };
  if (source.executionSetRef) {
    const taskId = createSessionId(commandId);
    const prepared = await prepareProtocolExecutionSet(context, {
      workspace: { ...buildWorkspaceRef(origin), remoteSessionId: source.remoteSessionId },
      taskId,
      requestId: commandId,
      execution: { mode: "worktree", collaboration: true, taskName: "Fork collaboration" },
      mcpServers: record.executionMcpServers,
      forkSource: {
        executionSetId: source.executionSetRef.executionSetId,
        sessionId: record.app.sessionId,
      },
    });
    assertForkSourceIdle(record);
    return { taskId, ...prepared };
  }
  const { binding: parentBinding } = await context.requestClient(
    lcodeProtocolMethods.worktreeGetBinding,
    { ...origin, taskId: source.bindingOwnerTaskId ?? record.app.sessionId },
    worktreeGetBindingResultSchema,
    { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
  );
  const originalServers = parentBinding
    ? remapFilesystemMcpServers(
        record.executionMcpServers,
        {
          repositoryRoot: parentBinding.checkoutPath,
          checkoutPath: parentBinding.repositoryRoot,
          workspacePath: origin.workspacePath,
        },
        source.workspacePath,
      )
    : record.executionMcpServers;
  const taskId = createSessionId(commandId);
  const parentSession = await context.deps.sessionStore?.getSession(record.app.sessionId);
  const taskName = await summarizeWorktreeTaskName(context, {
    workspace: {
      ...origin,
      workspaceKey: origin.workspaceIdentity?.trim() || origin.workspacePath,
      remoteSessionId: source.remoteSessionId,
    },
    taskId,
    text: parentSession?.title ?? "",
    modelSelection: record.app.runtime?.getSessionModelSelection(),
    fallbackName: "分叉会话",
  });
  // 分叉沿用来源的托管策略，子树须由 Host 独立准备；旧记录可从持久化引用识别托管来源。
  const environmentPolicy =
    parentBinding?.environmentRef || source.environmentRef
      ? "managed"
      : parentBinding?.environmentPolicy;
  if (environmentPolicy === "managed") await requireManagedEnvironment(context, origin);
  // 命名及能力查询会等待异步结果，快照前重新检查来源是否空闲。
  assertForkSourceIdle(record);
  const binding = await context.requestClient(
    lcodeProtocolMethods.worktreePrepareExecution,
    {
      ...origin,
      requestId: commandId,
      taskId,
      taskName,
      ...(environmentPolicy ? { environmentPolicy } : {}),
      forkSource: {
        workspacePath: source.workspacePath,
        workspaceIdentity: source.workspaceIdentity,
      },
      sourceFolderPaths: filesystemMcpRoots(originalServers, origin.workspacePath),
      ...(parentBinding
        ? {
            setupCommands:
              parentBinding.preparation?.environmentSource === "explicit" ||
              (!parentBinding.preparation && parentBinding.setup?.commands.length)
                ? parentBinding.setup?.commands
                : undefined,
            copyIgnoredPaths: parentBinding.setup?.copyIgnoredPaths,
            projectId: parentBinding.projectId,
          }
        : {}),
    },
    worktreeExecutionBindingSchema,
    { timeoutMs: PROTOCOL_PREPARATION_REQUEST_TIMEOUT_MS },
  );
  if (
    binding.status !== "ready" ||
    binding.taskId !== taskId ||
    binding.originalWorkspacePath !== origin.workspacePath ||
    binding.originalWorkspaceIdentity !== origin.workspaceIdentity
  )
    throw new Error("Fork worktree binding does not match its owner");
  if (
    environmentPolicy === "managed" &&
    (!runtimeEnvironmentReferenceSchema.safeParse(binding.environmentRef).success ||
      binding.environmentRef?.environmentId === parentBinding?.environmentRef?.environmentId ||
      binding.environmentRef?.environmentId === source.environmentRef?.environmentId)
  )
    throw new Error("Fork requires a new ready managed environment");
  const workspace = {
    ...buildWorkspaceRef(binding),
    executionBindingId: binding.id,
    originWorkspacePath: binding.originalWorkspacePath,
    originWorkspaceIdentity: binding.originalWorkspaceIdentity,
    ...(source.remoteSessionId ? { remoteSessionId: source.remoteSessionId } : {}),
  };
  await retainRuntimeEnvironmentSession(context, workspace, taskId);
  return {
    taskId,
    workspace,
    mcpServers: remapFilesystemMcpServers(originalServers, binding, origin.workspacePath),
  };
}
