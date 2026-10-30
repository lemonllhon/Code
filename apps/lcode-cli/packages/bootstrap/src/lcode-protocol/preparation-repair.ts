import {
  lcodeProtocolMethods,
  worktreePreparationCapabilitiesSchema,
  worktreePrepareRepairResultSchema,
  type ExecutionIntent,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { buildWorkspaceRef } from "./workspace.js";
import { PROTOCOL_METADATA_REQUEST_TIMEOUT_MS } from "./protocol-request-deadlines.js";

type Context = Pick<LCodeProtocolAgentServerContext, "requestClient">;
export async function negotiatePreparationDecisions(
  context: Context,
  workspace: LCodeWorkspaceRef,
) {
  await context.requestClient(
    lcodeProtocolMethods.worktreePreparationCapabilities,
    {
      workspacePath: workspace.workspacePath,
      workspaceIdentity: workspace.workspaceIdentity,
    },
    worktreePreparationCapabilitiesSchema,
    { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
  );
}

export async function prepareRepairExecution(
  context: Context,
  input: {
    workspace: LCodeWorkspaceRef;
    execution: ExecutionIntent;
    taskId: string;
  },
) {
  const repair = input.execution.preparationRepair;
  if (!repair) throw new Error("Preparation repair intent is missing");
  await negotiatePreparationDecisions(context, input.workspace);
  const result = await context.requestClient(
    lcodeProtocolMethods.worktreeClaimPreparationRepair,
    {
      workspacePath: input.execution.originWorkspacePath ?? input.workspace.workspacePath,
      workspaceIdentity:
        input.execution.originWorkspaceIdentity ?? input.workspace.workspaceIdentity,
      ...repair,
      sessionId: input.taskId,
    },
    worktreePrepareRepairResultSchema,
    { timeoutMs: PROTOCOL_METADATA_REQUEST_TIMEOUT_MS },
  );
  if (
    !("kind" in result) ||
    result.kind !== "preparation" ||
    result.bindingId !== repair.bindingId ||
    result.decisionId !== repair.decisionId ||
    result.issueRevision !== repair.issueRevision
  )
    throw new Error("Host preparation repair claim does not match the decision");
  return {
    workspace: {
      ...buildWorkspaceRef(result),
      originWorkspacePath: result.originWorkspacePath,
      ...(result.originWorkspaceIdentity
        ? { originWorkspaceIdentity: result.originWorkspaceIdentity }
        : {}),
      ...(input.workspace.remoteSessionId
        ? { remoteSessionId: input.workspace.remoteSessionId }
        : {}),
    },
    // 未就绪托管环境不能作为普通 runtime 使用；基础工具只在领取的 checkout 上执行。
    worktreeRepair: result,
    mcpServers: [],
  };
}
