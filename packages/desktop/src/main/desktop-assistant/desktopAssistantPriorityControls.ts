import type {
  AssistantToHostMessage,
  HostToAssistantMessage,
} from "@lcode/shared/desktop-assistant";
import type {
  ActiveBindingState,
  AssistantRouterContext,
  DesktopAssistantHostPort,
} from "./desktopAssistantMessageRouter.js";
import type { ProjectedSessionProgressUpdate } from "./desktopAssistantSessionProjection.js";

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
    msg.type !== "assistant.cancelSubmission" &&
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
  // 接管与停止可并发，幂等范围是当前绑定的 requestId。过期 ID 不得递增 Host 的提交代次。
  const controls = (current.pendingControls ??= new Map<string, Promise<void>>());
  const existing = controls.get(msg.requestId);
  if (existing) return existing;
  const run = async () => {
    const target = {
      ownerHostId: current.ownerHostId,
      workspacePath: current.workspacePath,
      workspaceIdentity: current.workspaceIdentity,
      sessionId: current.sessionId,
    };
    const takeover = msg.type === "assistant.takeOverComputerUse";
    let result: Awaited<ReturnType<NonNullable<DesktopAssistantHostPort["cancelSubmission"]>>>;
    if (msg.type === "assistant.cancelSubmission") {
      result = (await ctx.hostPort.cancelSubmission?.(msg).catch(() => ({
        status: "unconfirmed" as const,
        reasonCode: "fault.command.stopFailed",
      }))) ?? { status: "rejected", reasonCode: "cancel_unsupported" };
    } else if (msg.type === "assistant.stop") {
      result =
        current.latestProgress?.activeForegroundExecutionId === msg.expectedForegroundExecutionId
          ? await ctx.hostPort
              .stopExecution({
                ...target,
                expectedForegroundExecutionId: msg.expectedForegroundExecutionId,
              })
              .catch(() => ({
                status: "unconfirmed" as const,
                reasonCode: "fault.command.stopFailed",
              }))
          : { status: "stale", reasonCode: "execution_stale" };
    } else {
      result =
        current.activeCuaTurn?.turnId === msg.expectedTurnId
          ? await ctx.hostPort
              .takeOverComputerUse({
                ...target,
                expectedTurnId: msg.expectedTurnId,
                clientId: `desktop-assistant-${current.bindingId}`,
              })
              .catch(() => ({
                status: "unconfirmed" as const,
                reasonCode: "fault.command.cuaReleaseUnconfirmed",
              }))
          : { status: "stale", reasonCode: "fault.command.cuaStaleTurn" };
    }
    const ack: HostToAssistantMessage = {
      type: "host.controlAck",
      requestId: msg.requestId,
      bindingId: msg.bindingId,
      bindingGeneration: msg.bindingGeneration,
      controlKind: takeover ? "takeOverComputerUse" : "stop",
      ...(takeover ? { turnId: msg.expectedTurnId } : {}),
      status: result.status,
      ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
    };
    current.seenRequests.set(msg.requestId, ack);
    if (ctx.getBinding() === current && current.hostAlive) ctx.send(ack);
  };
  const result = run().finally(() => controls.delete(msg.requestId));
  controls.set(msg.requestId, result);
  return result;
}

export function trackSubmission(
  binding: ActiveBindingState,
  update: ProjectedSessionProgressUpdate,
) {
  // 完整投影携带命令来源（也可能清空），单独的 CUA 状态变化不能覆盖执行归属。
  if (
    "activeSourceCommandId" in update ||
    update.activeForegroundExecutionId ||
    update.phase === "completed" ||
    update.phase === "error"
  )
    binding.activeSourceCommandId = update.activeSourceCommandId;
  // 抢占时旧轮终态可能晚于下一条提交，只有匹配的命令结算才能撤掉断开时的取消入口。
  if (!update.lastSettledInputCommandId || !binding.latestSubmitRequestId) return;
  const latest = binding.seenRequests.get(binding.latestSubmitRequestId);
  if (latest?.type === "host.submitAck" && latest.commandId === update.lastSettledInputCommandId)
    binding.latestSubmitRequestId = undefined;
}

/** 仅清理本绑定自己提交的任务；释放不依赖停止响应，不能转投其他窗口或主会话。 */
export async function releaseAssistantTasks(
  port: DesktopAssistantHostPort,
  binding: ActiveBindingState,
) {
  if (!binding.hostAlive) return;
  const {
    ownerHostId,
    workspacePath,
    workspaceIdentity,
    sessionId,
    activeCuaTurn,
    latestSubmitRequestId,
    activeSourceCommandId,
  } = binding;
  const target = { ownerHostId, workspacePath, workspaceIdentity, sessionId };
  const requests: Promise<unknown>[] = [];
  const execution = binding.latestProgress?.activeForegroundExecutionId;
  const last = latestSubmitRequestId && binding.seenRequests.get(latestSubmitRequestId);
  // 前台可能仍是旧指令或主窗口的任务。只停止本绑定发起的执行，另行撤销未关联到该执行的新请求。
  const ownsExecution =
    activeSourceCommandId &&
    Array.from(binding.seenRequests.values()).some(
      (ack) =>
        ack.type === "host.submitAck" &&
        ack.status !== "rejected" &&
        ack.commandId === activeSourceCommandId,
    );
  if (execution && ownsExecution)
    requests.push(port.stopExecution({ ...target, expectedForegroundExecutionId: execution }));
  if (
    last &&
    last.type === "host.submitAck" &&
    last.status !== "rejected" &&
    port.cancelSubmission &&
    (!execution || !ownsExecution || last.commandId !== activeSourceCommandId)
  ) {
    requests.push(
      port.cancelSubmission({
        bindingId: binding.bindingId,
        bindingGeneration: binding.bindingGeneration,
        expectedSubmitRequestId: last.requestId,
      }),
    );
  }
  if (activeCuaTurn && (!activeSourceCommandId || ownsExecution)) {
    requests.push(
      port.takeOverComputerUse({
        ...target,
        expectedTurnId: activeCuaTurn.turnId,
        clientId: `desktop-assistant-disconnect-${binding.bindingId}`,
      }),
    );
  }
  await Promise.allSettled(requests);
}
