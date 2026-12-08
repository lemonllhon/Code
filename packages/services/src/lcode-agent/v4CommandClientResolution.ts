import {
  commandPayloadSchemas,
  type CommandAck,
  type CommandEnvelope,
} from "@lcode/shared/lcode-protocol-v4";
import {
  LCODE_AGENT_RUNTIME_UNAVAILABLE_CODE,
  type LCodeAgentWorkspaceTarget,
} from "./lcodeAgent.js";
import type { AgentStartupSource } from "./lcodeAgentProcessManager.js";
import type { LCodeProtocolClient } from "./lcodeProtocolClient.js";

function isRuntimeUnavailableError(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && error.code === LCODE_AGENT_RUNTIME_UNAVAILABLE_CODE
  );
}

export type V4ConversationCommandResolution =
  | { kind: "client"; client: LCodeProtocolClient }
  | { kind: "noop"; ack: CommandAck };

export async function tryGetExistingReadOnlyClient(
  target: LCodeAgentWorkspaceTarget,
  getExistingClient: (target: LCodeAgentWorkspaceTarget) => Promise<LCodeProtocolClient>,
): Promise<LCodeProtocolClient | null> {
  try {
    return await getExistingClient(target);
  } catch (error) {
    if (isRuntimeUnavailableError(error)) return null;
    throw error;
  }
}

/**
 * 解析 V4 会话命令的目标协议客户端。
 * 原因：V4 deleteSession 仅关闭 CLI 内存中的活跃会话，不含持久化删除；项目销毁后草稿预热延迟卸载若仍走
 * start-if-needed，会把刚被 disposeWorkspace 摘除的已删除项目重新拉起第 2 代 Agent 进程。
 * 修复依据：对 deleteSession 固定采用 existing-only，目标工作区已无存活运行时时直接构造 noop ACK。
 */
export async function resolveV4ConversationCommand(params: {
  target: LCodeAgentWorkspaceTarget;
  envelope: CommandEnvelope;
  getClient: (
    target: LCodeAgentWorkspaceTarget,
    startupSource?: AgentStartupSource,
  ) => Promise<LCodeProtocolClient>;
  getExistingClient: (target: LCodeAgentWorkspaceTarget) => Promise<LCodeProtocolClient>;
}): Promise<V4ConversationCommandResolution> {
  if (params.envelope.type === "deleteSession") {
    try {
      return { kind: "client", client: await params.getExistingClient(params.target) };
    } catch (error) {
      if (isRuntimeUnavailableError(error)) {
        return {
          kind: "noop",
          ack: {
            commandId: params.envelope.commandId,
            status: "noop",
            reasonCode: "runtime_unavailable",
            revisionAtDecision: params.envelope.baseRevision ?? 0,
          },
        };
      }
      throw error;
    }
  }
  const startupSource: AgentStartupSource =
    params.envelope.type === "createSession" &&
    !commandPayloadSchemas.createSession.safeParse(params.envelope.payload).data?.firstInput
      ? "draft-create"
      : "conversation-command";
  return { kind: "client", client: await params.getClient(params.target, startupSource) };
}
