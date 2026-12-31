import type { SessionId, SessionTaskType } from "@lcode/contracts";
import type { LCodeWorkspaceRef } from "@lcode/shared";
import type { ColdSessionReadObservation } from "../lcode-protocol-v4/v4-gateway-contract.js";
import { isReadOnlyChildTaskType } from "./child-session-policy.js";
import { resolveConversationReadWorkspace } from "./conversation-read-workspace.js";
import type { LCodeProtocolAgentServerContext } from "./server-types.js";
import { WORKTREE_BINDING_ENTRY } from "./workspace.js";

/**
 * 冷打开历史会话的轻量只读预检（Read-First Cold Subscribe）。
 *
 * 根因：过去点击任意冷历史会话都会在首帧返回前同步执行完整 activateSessionForResume
 * （建 App、扫描插件与技能、探测 Shell/Git、水合全历史模型上下文与 1200+ checkpoint），
 * 占长会话冷打开耗时的 80%–96%。
 * 修复依据：先在 <2ms 内核对会话存在性、只读子任务归属，以及是否存在 worktree 绑定或
 * workflow execution owner 阻塞风险；普通无阻塞历史会话返回 "deferred"，由网关先直接
 * 构建只读权威投影交付首帧，待首个需要运行时的命令到达时再经同一 READY 单飞门激活。
 */
export async function observeColdSessionForRead(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
  workspace?: LCodeWorkspaceRef,
): Promise<ColdSessionReadObservation> {
  const { status } = await inspectColdSession(context, sessionId, workspace);
  return { status };
}

/** 没有运行时 record 时，显式采纳也要复核只读侧聊和子任务限制。 */
export async function resolveDeferredCheckoutWorkspace(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
  workspace?: LCodeWorkspaceRef,
): Promise<LCodeWorkspaceRef | undefined> {
  const cold = await inspectColdSession(context, sessionId, workspace);
  if (
    cold.status !== "deferred" ||
    cold.taskType === "selection_side_chat" ||
    cold.taskType === "nested_workflow_child"
  )
    return undefined;
  return cold.workspace;
}

/** 只读预检和冷态显式采纳共用身份与执行权检查，路径只从权威会话记录解析。 */
async function inspectColdSession(
  context: LCodeProtocolAgentServerContext,
  sessionId: string,
  workspace?: LCodeWorkspaceRef,
): Promise<
  | Exclude<ColdSessionReadObservation, { status: "deferred" }>
  | { status: "deferred"; workspace: LCodeWorkspaceRef; taskType?: SessionTaskType }
> {
  const store = context.deps.sessionStore;
  const persisted = await store?.getSession(sessionId as SessionId);
  if (!persisted) {
    context.logger?.warn("LCode Protocol v4 cold subscribe has no persisted session", {
      activeSessionCount: context.sessions.size,
      event: "lcode_protocol.v4.resume_persisted_missing",
      module: "bootstrap.lcode_protocol",
      sessionId,
    });
    return { status: "notFound" };
  }
  if (isReadOnlyChildTaskType(persisted.taskType)) {
    await resolveConversationReadWorkspace(context, sessionId, persisted, workspace);
    return { status: "observed" };
  }
  if (persisted.taskType === "worktree_repair") {
    return { status: "requiresActivation" };
  }
  if (
    workspace?.executionBindingId ||
    workspace?.executionSetRef ||
    workspace?.projectCombinationId
  ) {
    return { status: "requiresActivation" };
  }
  const worktreeEntries = await store?.sessionEntries?.({
    sessionID: sessionId as SessionId,
    type: WORKTREE_BINDING_ENTRY,
  });
  if ((worktreeEntries?.length ?? 0) > 0) {
    return { status: "requiresActivation" };
  }
  const resolvedWorkspace = await resolveConversationReadWorkspace(
    context,
    sessionId,
    persisted,
    workspace,
  );
  const workspaceKey =
    resolvedWorkspace.workspaceIdentity?.trim() || resolvedWorkspace.workspacePath;
  const workflowStore = store as
    | (NonNullable<typeof store> & {
        acquireWorkflowExecutionOwner?: unknown;
        hasWorkflowExecutionOwnerOrActiveRun?: (input: {
          parentSessionId: string;
          workspaceKey: string;
        }) => boolean | Promise<boolean>;
      })
    | undefined;
  if (typeof workflowStore?.hasWorkflowExecutionOwnerOrActiveRun === "function") {
    if (
      await workflowStore.hasWorkflowExecutionOwnerOrActiveRun({
        parentSessionId: sessionId,
        workspaceKey,
      })
    ) {
      return { status: "requiresActivation" };
    }
  } else if (typeof workflowStore?.acquireWorkflowExecutionOwner === "function") {
    // 自定义/测试 store 未实现只读探测时保守回落完整 activation，不漏检 workflow owner 冲突。
    return { status: "requiresActivation" };
  }
  return { status: "deferred", workspace: resolvedWorkspace, taskType: persisted.taskType };
}
