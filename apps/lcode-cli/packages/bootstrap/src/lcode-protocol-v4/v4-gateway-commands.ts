import { localTtftNow } from "@lcode/shared/lcode-protocol-v4";
import type { LCodeWorkspaceRef } from "@lcode/shared";
import type {
  CommandAck,
  CommandsQueryResult,
  ConversationSnapshot,
  ConversationInputIntent,
} from "@lcode/shared/lcode-protocol-v4";
import {
  PROTOCOL_V4_LIMITS,
  commandsQueryParamsSchema,
  commandsQueryResultSchema,
  parseCommandEnvelope,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { type V4GatewayState } from "./v4-gateway-state.js";
import { V4CommandNoopError, V4CommandNotImplementedError } from "./v4-gateway-errors.js";
import { ensurePublisher } from "./v4-gateway-publishers.js";
import {
  cancelDeferredPrewarm,
  ensureColdReadyPublisher,
  resumeActivationFault,
} from "./v4-gateway-cold-ready.js";
import type { V4CommandAdmission } from "./commands/types.js";

function validateActivationScope(
  gateway: V4GatewayState,
  sessionId: string,
  workspace: LCodeWorkspaceRef,
) {
  const guard = gateway.host.validateConversationReadScope;
  if (!guard) throw new Error("Cold command workspace validation is unavailable");
  return guard.call(gateway.host, sessionId, workspace, true);
}

function activationFailure(
  gateway: V4GatewayState,
  sessionId: string,
  commandId: string,
  error: unknown,
): CommandAck {
  // 冷恢复把检出异常包装成订阅失败。输入还未入队，必须向发送方保留能指导恢复的原始错误码。
  const fault = resumeActivationFault(error, sessionId);
  const reasonCode = (error as { reasonCode?: unknown } | null)?.reasonCode;
  return {
    commandId,
    status: "rejected",
    reasonCode:
      fault?.reasonCode ??
      (typeof reasonCode === "string" ? reasonCode : "fault.command.activationUnavailable"),
    revisionAtDecision: gateway.publishers.get(sessionId)?.getSnapshot().revision ?? 0,
    message: fault?.message ?? (error instanceof Error ? error.message : String(error)),
  };
}

function recoveryGuard(snapshot: ConversationSnapshot | undefined) {
  if (snapshot?.worktreeRecoveryRequired)
    return {
      reasonCode: "guard.worktreeRecoveryRequired",
      message: snapshot.worktreeRecoveryRequired,
    };
  if (snapshot?.workflowOwnerUnavailable)
    return {
      reasonCode: "guard.workflowOwnerUnavailable",
      message: "Workflow execution ownership is unavailable. Retry restoring the conversation.",
    };
}

/**
 * v4/command：inbox 六态裁决；accepted 时执行副作用并把终态随响应返回。
 *
 * 这里曾经"立即回初始 ACK、后台 settle"，
 * 导致 createSession/forkAssistant 的调用方拿不到 result.sessionId（settle 只回填
 * 幂等表，只有同 commandId 重试才能读到）——违反
 * 「accepted 即时带 result」。命令副作用本身是快返回的（sendPrompt 后台起 turn），
 * await 不会把 RPC 挂到整个 turn 结束，所以同步等待终态。
 * settle 仍然固化结果供 duplicate 重放。
 */
export async function handleCommand(
  gateway: V4GatewayState,
  rawParams: unknown,
): Promise<CommandAck> {
  const parsed = parseCommandEnvelope(rawParams);
  let deferredCheckout: V4CommandAdmission["deferredCheckout"];
  if (parsed.ok) {
    const { envelope } = parsed;
    const sessionId = envelope.sessionId;
    const ready = sessionId ? gateway.readyFlights.get(sessionId) : undefined;
    if (ready && sessionId) {
      try {
        await ready;
      } catch (error) {
        // 并发命令共用会话恢复结果，失败时也要先核对本次请求的身份才能返回分支详情。
        if (envelope.activationWorkspace) {
          try {
            await validateActivationScope(gateway, sessionId, envelope.activationWorkspace);
          } catch (scopeError) {
            return activationFailure(gateway, sessionId, envelope.commandId, scopeError);
          }
        }
        return activationFailure(gateway, sessionId, envelope.commandId, error);
      }
    }
    const deferred =
      sessionId && !gateway.host.sessionExists(sessionId)
        ? gateway.deferredActivations.get(sessionId)
        : undefined;
    // 无订阅的受信发送仅为本次分支确认保留资格，其他命令仍须走原来的作用域与激活校验。
    if (
      sessionId &&
      deferred &&
      (!deferred.checkoutOnly || envelope.type === "adoptSourceCheckout")
    ) {
      try {
        if (envelope.activationWorkspace)
          await validateActivationScope(gateway, sessionId, envelope.activationWorkspace);
        if (envelope.type === "adoptSourceCheckout") {
          // 重新激活会再次被原分支校验挡住。只允许这一代只读投影显式修复基准，仍由 inbox 判重。
          cancelDeferredPrewarm(gateway, sessionId);
          deferredCheckout = {
            workspace: deferred.workspace,
            isCurrent: () =>
              !gateway.disposed &&
              gateway.deferredActivations.get(sessionId) === deferred &&
              !gateway.readyFlights.has(sessionId) &&
              !gateway.host.sessionExists(sessionId),
          };
        } else if (envelope.type !== "resolveWorkflowQuestion") {
          // 旧快照的 qid 只属于原内存注册表，作答仍交给 inbox，不唤醒冷会话。
          const declined = await activateColdCommandSession(
            gateway,
            sessionId,
            envelope.commandId,
            envelope.type === "sendText",
            deferred.resumeThoughtLevel,
            envelope.activationWorkspace ?? deferred.workspace,
          );
          if (declined) return declined;
        }
      } catch (error) {
        return activationFailure(gateway, sessionId, envelope.commandId, error);
      }
    }
    const snapshot = sessionId ? gateway.publishers.get(sessionId)?.getSnapshot() : undefined;
    // 恢复失败的根会话只能读；早于 inbox，避免把重试写成已接受的操作。
    const fault =
      recoveryGuard(snapshot) ?? (await gateway.host.validateCommandAdmission?.(envelope));
    if (fault)
      return {
        commandId: envelope.commandId,
        status: "rejected",
        revisionAtDecision: snapshot?.revision ?? 0,
        ...fault,
      };
    const workspace = envelope.activationWorkspace;
    if (sessionId && workspace && envelope.type === "sendText") {
      try {
        await validateActivationScope(gateway, sessionId, workspace);
        const declined = await activateColdCommandSession(
          gateway,
          sessionId,
          envelope.commandId,
          true,
          undefined,
          workspace,
          "scopedSend",
        );
        if (declined) return declined;
      } catch (error) {
        return activationFailure(gateway, sessionId, envelope.commandId, error);
      }
    }
  }
  let ttftCapacityRejected = false;
  if (parsed.ok && parsed.envelope.ttft) {
    const sessionId = parsed.envelope.sessionId;
    const control = sessionId
      ? gateway.publishers.get(sessionId)?.getSnapshot().control
      : undefined;
    ttftCapacityRejected = !gateway.localTtft.receive(parsed.envelope, control?.canStop === true);
  }
  const outcome = await gateway.inbox.handle(rawParams);
  if (outcome.kind === "ack")
    return {
      ...outcome.ack,
      ...(ttftCapacityRejected ? { ttftExcluded: "capacity" as const } : {}),
    };
  gateway.localTtft.admitted(outcome.envelope.commandId);
  let durableInputIntent: ConversationInputIntent | null = null;
  let settledAck: CommandAck | null = null;
  type CommandFinal = Parameters<typeof outcome.settle>[0];
  const reportError = (scope: string, error: unknown): void => {
    try {
      gateway.host.onError?.(scope, error);
    } catch {
      // 错误观察器不能反向破坏 command final 与 session FIFO 的收口。
    }
  };
  const settleOnce = (final: CommandFinal): CommandAck => {
    if (settledAck) return settledAck;
    const ack = {
      ...outcome.ack,
      ...final,
      ...(ttftCapacityRejected ? { ttftExcluded: "capacity" as const } : {}),
    };
    outcome.settle(final);
    settledAck = ack;
    return ack;
  };
  const cancelDurableInput = async (reason: string): Promise<void> => {
    if (!durableInputIntent) return;
    try {
      await gateway.host.cancelCommandInput?.(outcome.envelope, outcome.queueItemId, reason);
    } catch (cancelError) {
      // 原命令 ACK 必须保留真实执行结果；ledger cancel 失败单独告警，不能覆盖原错误。
      reportError("v4.command.input.cancel", cancelError);
    }
  };
  const releaseDurableInput = (
    final: Pick<CommandAck, "status" | "reasonCode" | "message" | "result">,
  ) => {
    if (!durableInputIntent || outcome.envelope.sessionId === null) return;
    try {
      gateway.inbox.releaseLiveInput(
        {
          sessionId: outcome.envelope.sessionId,
          commandId: durableInputIntent.sourceCommandId,
        },
        { ...outcome.ack, ...final },
      );
    } catch (releaseError) {
      reportError("v4.command.input.release", releaseError);
    }
  };
  try {
    const admission = {
      admissionSeq: outcome.admissionSeq,
      admittedAt: outcome.admittedAt,
      queueItemId: outcome.queueItemId,
      ...(deferredCheckout ? { deferredCheckout } : {}),
    };
    const admissionPublisher =
      outcome.envelope.type === "createSession"
        ? new ConversationTopicPublisher(`pending-${outcome.envelope.commandId}`, "admission", {
            now: gateway.now,
          })
        : outcome.envelope.sessionId === null
          ? null
          : ensurePublisher(gateway, outcome.envelope.sessionId);
    const admissionProjectionBytes = admissionPublisher?.measureInputAdmissionProjectionBytes(
      outcome.envelope,
      admission,
    );
    if (
      admissionProjectionBytes !== null &&
      admissionProjectionBytes !== undefined &&
      admissionProjectionBytes > PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes
    ) {
      return settleOnce({
        status: "failed",
        reasonCode: "proto.payloadTooLarge",
        message: `conversation projection would exceed ${PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes} bytes`,
      });
    }
    durableInputIntent =
      (await gateway.host.admitCommandInput?.(outcome.envelope, admission)) ?? null;
    if (durableInputIntent && outcome.envelope.sessionId !== null) {
      gateway.inbox.pinLiveInput(outcome.envelope.sessionId, durableInputIntent);
    }
    const result = await gateway.host.executeCommand(outcome.envelope, admission);
    const sessionId = outcome.envelope.sessionId;
    if (
      sessionId &&
      deferredCheckout?.isCurrent() &&
      gateway.deferredActivations.get(sessionId)?.checkoutOnly
    )
      gateway.deferredActivations.delete(sessionId);
    // 新建/侧聊命令采用结果会话的开关，避免把父会话或当前 App 设置误记到新会话。
    const telemetrySessionId =
      result?.type === "createSession" || result?.type === "createSelectionSideSession"
        ? result.sessionId
        : outcome.envelope.sessionId;
    const memoryEnabled = telemetrySessionId
      ? gateway.host.getSessionMemoryEnabled?.(telemetrySessionId)
      : undefined;
    const final = {
      status: "accepted" as const,
      ...(result ? { result } : {}),
      ...(memoryEnabled !== undefined ? { memoryEnabled } : {}),
    };
    return settleOnce(final);
  } catch (error) {
    // noop 不是失败（同值切换收口）：不进 onError，noop ACK 返回。
    if (error instanceof V4CommandNoopError) {
      await cancelDurableInput(error.reasonCode);
      const final = {
        status: "noop" as const,
        reasonCode: error.reasonCode,
      };
      releaseDurableInput(final);
      return settleOnce(final);
    }
    reportError("v4.command.execute", error);
    // 携带 reasonCode 的领域错误（V4PromptRejectedError / heldQueueDispositionRequired 等）
    // 原样上行，客户端才能按 guard 错误码分流；否则归一 executionFailed。
    const domainReasonCode =
      typeof (error as { reasonCode?: unknown } | null)?.reasonCode === "string"
        ? String((error as { reasonCode: string }).reasonCode)
        : null;
    const final = {
      status: "failed" as const,
      reasonCode:
        error instanceof V4CommandNotImplementedError
          ? "fault.command.notImplemented"
          : (domainReasonCode ?? "fault.command.executionFailed"),
      message: error instanceof Error ? error.message : String(error),
    };
    await cancelDurableInput(final.reasonCode);
    releaseDurableInput(final);
    return settleOnce(final);
  } finally {
    if (!settledAck) {
      // publisher/measure/admission 任一同步异常过去会跳过 settle，
      // 导致相同 command 永久等待、同 session FIFO 也无法继续 admission。
      const final = {
        status: "failed" as const,
        reasonCode: "fault.command.executionFailed",
        message: "command admission terminated before a durable final was recorded",
      };
      releaseDurableInput(final);
      settleOnce(final);
    }
  }
}

async function activateColdCommandSession(
  gateway: V4GatewayState,
  sessionId: string,
  commandId: string,
  checkReceiptFirst: boolean,
  resumeThoughtLevel?: string,
  workspace?: LCodeWorkspaceRef,
  origin?: "scopedSend",
): Promise<CommandAck | undefined> {
  const existing = gateway.readyFlights.get(sessionId);
  if (!existing && gateway.host.sessionExists(sessionId)) return;
  if (checkReceiptFirst) {
    const [receipt] = await gateway.inbox.query([{ sessionId, commandId }]);
    // 回执已知时仍交同一 inbox 判重。历史读取本身没有可供 sendText 使用的 App record。
    if (receipt?.result !== "unknown") {
      if (receipt?.result.reasonCode === "fault.command.queryUnavailable") return receipt.result;
      return;
    }
  }
  const pending = gateway.readyFlights.get(sessionId) ?? existing;
  if (!pending && gateway.host.sessionExists(sessionId)) return;
  const publisher = await (pending ??
    ensureColdReadyPublisher(gateway, sessionId, resumeThoughtLevel, workspace, origin));
  const updated = publisher.getSnapshot();
  const fault = recoveryGuard(updated);
  if (!fault) return;
  return {
    commandId,
    status: "rejected",
    revisionAtDecision: updated.revision,
    ...fault,
  };
}

/** v4/commands/query：同 key 与 handleCommand 共用 CommandInbox gate。 */
export async function queryCommands(
  gateway: Pick<V4GatewayState, "inbox" | "localTtft" | "readyFlights">,
  rawParams: unknown,
): Promise<CommandsQueryResult> {
  const receivedAt = localTtftNow();
  const params = commandsQueryParamsSchema.parse(rawParams);
  // 校准是纯时钟探测，不能触发命令账本查询、恢复或 admission gate。
  if (params.clock)
    return {
      results: params.commands.map((key) => ({ key, result: "unknown" as const })),
      clock: { instanceId: gateway.localTtft.instanceId, receivedAt, sentAt: localTtftNow() },
    };
  await Promise.all(
    params.commands.map((key) => {
      const ready = key.sessionId === null ? undefined : gateway.readyFlights.get(key.sessionId);
      return ready;
    }),
  );
  return commandsQueryResultSchema.parse({
    results: await gateway.inbox.query(params.commands),
  });
}
