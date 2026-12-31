import { randomUUID } from "node:crypto";
import type { CommandAck } from "@lcode/shared/lcode-protocol-v4";
import type { ILCodeAgentService } from "@lcode/services";
import type { DesktopAssistantHostPort } from "./desktopAssistantMessageRouter.js";
import type { ProjectedSessionProgressUpdate } from "./desktopAssistantSessionProjection.js";

type Submit = Parameters<DesktopAssistantHostPort["submitText"]>[0];
type Cancel = Parameters<NonNullable<DesktopAssistantHostPort["cancelSubmission"]>>[0];
type Receipt = Awaited<ReturnType<NonNullable<DesktopAssistantHostPort["cancelSubmission"]>>>;
type Target = Pick<Submit, "ownerHostId" | "workspacePath" | "workspaceIdentity" | "sessionId">;
interface Pending {
  target: Target;
  commandId?: string;
  execution?: string;
  cancellation?: PromiseWithResolvers<Receipt>;
  stopping?: boolean;
  scope: string;
  admission?: PromiseWithResolvers<void>;
  creation?: Promise<CommandAck>;
  unconfirmed?: boolean;
}

const cancelled = { status: "accepted", reasonCode: "submission_cancelled" } as const;
const unknown = { status: "unconfirmed", reasonCode: "fault.command.stopFailed" } as const;
function key(binding: Pick<Cancel, "bindingId" | "bindingGeneration">, requestId: string) {
  return JSON.stringify([binding.bindingId, binding.bindingGeneration, requestId]);
}

// 只保留桥接在途请求的归属，不缓存指令原文。运行事实只接受原 Host 投影，不猜测下一条执行就是本次发送。
export function createAssistantSubmissionControl(stop: DesktopAssistantHostPort["stopExecution"]) {
  const pending = new Map<string, Pending>();

  function issueStop(entry: Pending) {
    if (!entry.cancellation || !entry.execution || entry.stopping) return;
    const receipt = entry.cancellation;
    entry.stopping = true;
    void stop({ ...entry.target, expectedForegroundExecutionId: entry.execution })
      .catch(() => unknown)
      .then((result) => {
        receipt.resolve(result);
        if (result.status !== "accepted") {
          entry.stopping = false;
          entry.cancellation = undefined;
        }
      });
  }

  function begin(input: Submit) {
    const id = key(input, input.requestId);
    const { ownerHostId, workspacePath, workspaceIdentity, sessionId } = input;
    const scope = JSON.stringify([
      input.bindingId,
      input.bindingGeneration,
      ownerHostId,
      workspaceIdentity?.trim() || workspacePath,
    ]);
    // 新指令不能被旧窗口查询、模型推理或工具重试压在后面。仅已提交给 V4 的准入
    // 请求需要等它返回，避免两次 startNow 争同一份前台租约。
    let creation: Promise<CommandAck> | undefined;
    const earlier = new Map<string, Pending>();
    for (const [priorId, prior] of pending) {
      if (prior.scope !== scope || prior.target.sessionId !== sessionId) continue;
      if (!prior.commandId) {
        // 同一草稿建会话不包含用户正文，沿用这次创建可避免连续改口留下多个空会话。
        creation = prior.creation;
        pending.delete(priorId);
        prior.cancellation?.resolve(cancelled);
      } else earlier.set(priorId, prior);
    }
    const entry: Pending = {
      scope,
      creation,
      target: { ownerHostId, workspacePath, workspaceIdentity, sessionId },
    };
    pending.set(id, entry);
    const isCurrent = () => pending.get(id) === entry && !entry.cancellation;
    return {
      isCurrent,
      createDraftSession: (create: () => Promise<CommandAck>) => (entry.creation ??= create()),
      waitForAdmission: async () => {
        await Promise.all(Array.from(earlier.values(), (prior) => prior.admission?.promise));
        return isCurrent();
      },
      replacesWork: () => Array.from(earlier.keys()).some((priorId) => pending.has(priorId)),
      onDispatch: (sessionId: string, commandId: string) => {
        entry.target.sessionId = sessionId;
        entry.commandId = commandId;
        entry.admission = Promise.withResolvers<void>();
      },
      settle: (status: string) => {
        entry.admission?.resolve();
        if (pending.get(id) !== entry) return;
        if (status === "rejected" || !entry.commandId) {
          pending.delete(id);
          entry.cancellation?.resolve(cancelled);
        } else if (status === "unknown") {
          entry.unconfirmed = true;
          entry.cancellation?.resolve(unknown);
        } else if (status === "accepted") {
          // 新轮已通过前台准入，旧请求不能再影响此轮的停止或重置。
          for (const [priorId, prior] of earlier) {
            if (pending.get(priorId) !== prior) continue;
            pending.delete(priorId);
            if (!prior.stopping)
              prior.cancellation?.resolve({ status: "stale", reasonCode: "submission_settled" });
          }
        }
      },
    };
  }

  async function cancel(input: Cancel): Promise<Receipt> {
    const id = key(input, input.expectedSubmitRequestId);
    const entry = pending.get(id);
    if (!entry) return { status: "stale", reasonCode: "submission_stale" };
    if (!entry.commandId) {
      // 窗口查询、握手或会话创建尚未完成，直接撤销准入，不发送针对未知会话的 stop。
      pending.delete(id);
      return cancelled;
    }
    entry.cancellation ??= Promise.withResolvers<Receipt>();
    issueStop(entry);
    if (!entry.stopping && entry.unconfirmed) entry.cancellation.resolve(unknown);
    return entry.cancellation.promise;
  }

  function observe(update: ProjectedSessionProgressUpdate) {
    for (const [id, entry] of pending) {
      const target = entry.target;
      if (
        !entry.commandId ||
        update.sessionId !== target.sessionId ||
        update.workspaceKey !== (target.workspaceIdentity?.trim() || target.workspacePath)
      )
        continue;
      // 运行投影或终态已能证明原命令获准，不能再让迟到的 RPC 回执阻塞后来的指令。
      if (
        update.activeSourceCommandId === entry.commandId ||
        update.lastSettledInputCommandId === entry.commandId
      )
        entry.admission?.resolve();
      if (update.phase === "disconnected") {
        entry.unconfirmed = true;
        entry.cancellation?.resolve(unknown);
      } else if (
        update.lastSettledInputCommandId === entry.commandId ||
        // 抢占先发布旧轮终态。新请求尚未关联执行 ID 时不能被这条终态删除。
        (entry.execution &&
          !update.lastSettledInputCommandId &&
          (update.phase === "completed" || update.phase === "error"))
      ) {
        pending.delete(id);
        if (!entry.stopping)
          entry.cancellation?.resolve({ status: "stale", reasonCode: "submission_settled" });
      } else if (
        update.activeSourceCommandId === entry.commandId &&
        update.activeForegroundExecutionId &&
        (update.phase === "running" || update.phase === "waitingApproval")
      ) {
        entry.execution ??= update.activeForegroundExecutionId;
        if (entry.execution === update.activeForegroundExecutionId) issueStop(entry);
      }
    }
  }

  function clear() {
    for (const entry of pending.values()) {
      entry.admission?.resolve();
      entry.cancellation?.resolve(unknown);
    }
    pending.clear();
  }
  return {
    begin,
    cancel,
    observe,
    clear,
    hasDispatched: () =>
      Array.from(pending.values()).some((entry) => entry.commandId !== undefined),
  };
}

/** 高优先级控制在原 Host 上独立下发，不等待其他请求返回。 */
export function createAssistantExecutionControls(
  agentService: ILCodeAgentService,
  assistantClientId: string,
  ensureAgentV4Handshake: () => Promise<void>,
): Pick<DesktopAssistantHostPort, "stopExecution" | "takeOverComputerUse"> {
  type Stop = DesktopAssistantHostPort["stopExecution"];
  const stopping = new Map<string, ReturnType<Stop>>();
  const sendStop: Stop = async (input) => {
    await ensureAgentV4Handshake();
    const ack = await agentService.sendConversationCommandV4({
      workspacePath: input.workspacePath,
      ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
      clientMode: "desktop-continuous",
      envelope: {
        commandId: randomUUID(),
        clientId: assistantClientId,
        sessionId: input.sessionId,
        type: "stop",
        payload: { expectedForegroundExecutionId: input.expectedForegroundExecutionId },
        issuedAt: Date.now(),
      },
    });
    return ack.status === "accepted" || ack.status === "duplicate"
      ? { status: "accepted" }
      : { status: "rejected", reasonCode: ack.reasonCode };
  };
  return {
    stopExecution(input) {
      // 同时按执行 ID 停止、按请求 ID 撤销可能落在同一个执行上，仅合并在途的同一条 stop。
      const id = JSON.stringify([
        input.ownerHostId,
        input.workspaceIdentity?.trim() || input.workspacePath,
        input.sessionId,
        input.expectedForegroundExecutionId,
      ]);
      const existing = stopping.get(id);
      if (existing) return existing;
      const request = sendStop(input).finally(() => stopping.delete(id));
      stopping.set(id, request);
      return request;
    },
    async takeOverComputerUse(input) {
      await ensureAgentV4Handshake();
      const ack = await agentService.sendConversationCommandV4({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        clientMode: "desktop-continuous",
        envelope: {
          commandId: randomUUID(),
          clientId: assistantClientId,
          sessionId: input.sessionId,
          type: "takeOverComputerUse",
          payload: { expectedTurnId: input.expectedTurnId },
          issuedAt: Date.now(),
        },
      });
      if (ack.status === "accepted" || ack.status === "duplicate") return { status: "accepted" };
      if (ack.reasonCode === "fault.command.cuaStaleTurn")
        return { status: "stale", reasonCode: ack.reasonCode };
      return {
        status: "unconfirmed",
        reasonCode: ack.reasonCode ?? "fault.command.cuaReleaseUnconfirmed",
      };
    },
  };
}

// 只复用同绑定、同会话、同轮次的释放回执。接管由原 Host 确认，后来的语音无需再次
// 释放同一轮，也不能把其他窗口的释放回执当成自己的。显式停止和接管仍由独立入口处理。
export function createAssistantHandoff(
  takeOver: DesktopAssistantHostPort["takeOverComputerUse"],
  clientId: string,
) {
  let last:
    | { key: string; turnId: string; pending: boolean; result: ReturnType<typeof takeOver> }
    | undefined;
  function release(input: Submit) {
    const {
      ownerHostId,
      workspacePath,
      workspaceIdentity,
      sessionId,
      bindingId,
      bindingGeneration,
    } = input;
    const key = JSON.stringify([
      bindingId,
      bindingGeneration,
      ownerHostId,
      workspaceIdentity?.trim() || workspacePath,
      sessionId,
    ]);
    const turnId = input.readCuaTurn?.();
    // CLI 可能先结束旧轮，再收到 Helper 的键鼠释放确认。此时界面没有 turnId，
    // 同一绑定的新请求仍必须等这份回执，不能通过一次改口绕过释放失败。
    if (last?.key === key && (last.turnId === turnId || (last.pending && !turnId))) return last;
    if (!turnId) return;
    const result: ReturnType<typeof takeOver> = takeOver({
      ownerHostId,
      workspacePath,
      workspaceIdentity,
      sessionId,
      expectedTurnId: turnId,
      clientId,
    })
      .catch(() => ({
        status: "unconfirmed" as const,
        reasonCode: "fault.command.cuaReleaseUnconfirmed",
      }))
      .then((ack) => {
        if (last?.result === result) {
          last.pending = false;
          if (ack.status !== "accepted") last = undefined;
        }
        return ack;
      });
    last = { key, turnId, result, pending: true };
    return last;
  }
  return (input: Submit, isCurrent: () => boolean, hasApproval: () => boolean) => {
    let releasedTurn: string | undefined;
    async function releaseCurrentTurn() {
      if (!isCurrent()) return "stale_generation";
      // 只允许单独答复原审批，不能让查询期间新出现的确认被普通指令跳过。
      if (hasApproval()) return "approval_pending";
      const turn = input.readCuaTurn?.();
      if (releasedTurn)
        return turn && turn !== releasedTurn ? "fault.command.cuaStaleTurn" : undefined;
      const handoff = release(input);
      if (!handoff) return;
      const ack = await handoff.result;
      if (ack.status !== "accepted") return ack.reasonCode ?? "fault.command.cuaReleaseUnconfirmed";
      releasedTurn = handoff.turnId;
      const currentTurn = input.readCuaTurn?.();
      if (currentTurn && currentTurn !== releasedTurn) return "fault.command.cuaStaleTurn";
      if (hasApproval()) return "approval_pending";
    }
    return { prepare: releaseCurrentTurn, didRelease: () => Boolean(releasedTurn) };
  };
}
