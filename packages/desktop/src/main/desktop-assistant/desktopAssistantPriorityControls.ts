import type {
  AssistantToHostMessage,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type {
  ActiveBindingState,
  AssistantRouterContext,
} from "./desktopAssistantMessageRouter.js";

/**
 * 桌面助手高优控制车道处理：取消听写、停止前台执行、接管电脑、以及灵动岛内联 L2 审批单次裁决。
 * 均绕过普通音频与提交队列，按 requestId 幂等去重并严格校验 bindingGeneration。
 */
export async function handlePriorityAssistantControl(
  ctx: AssistantRouterContext,
  msg: AssistantToHostMessage,
): Promise<void> {
  if (!ctx.isHandshakeComplete()) {
    ctx.sendError("handshake_required", "Handshake must succeed before sending control frames");
    return;
  }
  if (msg.type === "assistant.dictationCancel") {
    if (!ctx.matchesActiveBinding(msg.bindingId, msg.bindingGeneration)) {
      ctx.sendError(
        "stale_generation",
        "Dictation cancel binding generation mismatch",
        msg.requestId,
      );
      return;
    }
    await ctx.dictation.handleCancel(msg.attemptId);
    return;
  }
  if (
    msg.type !== "assistant.stop" &&
    msg.type !== "assistant.takeOverComputerUse" &&
    msg.type !== "assistant.resolveApproval"
  ) {
    return;
  }
  const current: ActiveBindingState | null = ctx.getBinding();
  if (!ctx.matchesActiveBinding(msg.bindingId, msg.bindingGeneration) || !current) {
    ctx.sendError("stale_generation", "Control binding generation expired", msg.requestId);
    return;
  }
  const cached = current.seenRequests.get(msg.requestId);
  if (cached) {
    ctx.send(cached);
    return;
  }
  if (msg.type === "assistant.stop") {
    const res = await ctx.hostPort
      .stopExecution({
        ownerHostId: current.ownerHostId,
        workspacePath: current.workspacePath,
        workspaceIdentity: current.workspaceIdentity,
        sessionId: current.sessionId,
        expectedForegroundExecutionId: msg.expectedForegroundExecutionId,
      })
      .catch(() => ({ status: "rejected" as const, reasonCode: "fault.command.stopFailed" }));
    const ack: HostToAssistantMessage = {
      type: "host.controlAck",
      requestId: msg.requestId,
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      controlKind: "stop",
      status: res.status,
      ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
    };
    current.seenRequests.set(msg.requestId, ack);
    ctx.send(ack);
    return;
  }
  if (msg.type === "assistant.resolveApproval") {
    if (typeof ctx.hostPort.resolveApproval !== "function") {
      const ack: HostToAssistantMessage = {
        type: "host.controlAck",
        requestId: msg.requestId,
        bindingId: msg.bindingId,
        bindingGeneration: msg.bindingGeneration,
        controlKind: "resolveApproval",
        status: "rejected",
        reasonCode: "approval_inline_unsupported",
      };
      current.seenRequests.set(msg.requestId, ack);
      ctx.send(ack);
      return;
    }
    const res = await ctx.hostPort
      .resolveApproval({
        ownerHostId: current.ownerHostId,
        workspacePath: current.workspacePath,
        workspaceIdentity: current.workspaceIdentity,
        sessionId: current.sessionId,
        interactionId: msg.interactionId,
        decision: msg.decision,
        optionId: msg.optionId,
      })
      .catch(() => ({
        status: "rejected" as const,
        reasonCode: "fault.command.resolveApprovalFailed",
      }));
    const ack: HostToAssistantMessage = {
      type: "host.controlAck",
      requestId: msg.requestId,
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      controlKind: "resolveApproval",
      status: res.status,
      ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
    };
    current.seenRequests.set(msg.requestId, ack);
    ctx.send(ack);
    return;
  }
  const res = await ctx.hostPort
    .takeOverComputerUse({
      ownerHostId: current.ownerHostId,
      workspacePath: current.workspacePath,
      workspaceIdentity: current.workspaceIdentity,
      sessionId: current.sessionId,
      expectedTurnId: msg.expectedTurnId,
      clientId: `desktop-assistant-${current.bindingId}`,
    })
    .catch(() => ({
      status: "unconfirmed" as const,
      reasonCode: "fault.command.cuaReleaseUnconfirmed",
    }));
  const ack: HostToAssistantMessage = {
    type: "host.controlAck",
    requestId: msg.requestId,
    bindingId: msg.bindingId,
    bindingGeneration: msg.bindingGeneration,
    controlKind: "takeOverComputerUse",
    status: res.status,
    turnId: msg.expectedTurnId,
    ...(res.reasonCode ? { reasonCode: res.reasonCode } : {}),
  };
  current.seenRequests.set(msg.requestId, ack);
  ctx.send(ack);
}
