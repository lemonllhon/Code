import { randomUUID } from "node:crypto";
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
  whileRunning: boolean;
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

  function begin(input: Submit, whileRunning = false) {
    const id = key(input, input.requestId);
    const { ownerHostId, workspacePath, workspaceIdentity, sessionId } = input;
    const entry: Pending = {
      whileRunning,
      target: { ownerHostId, workspacePath, workspaceIdentity, sessionId },
    };
    pending.set(id, entry);
    return {
      isCurrent: () => pending.get(id) === entry && !entry.cancellation,
      onDispatch: (sessionId: string, commandId: string) => {
        entry.target.sessionId = sessionId;
        entry.commandId = commandId;
      },
      settle: (status: string) => {
        if (pending.get(id) !== entry) return;
        if (status === "rejected" || !entry.commandId) {
          pending.delete(id);
          entry.cancellation?.resolve(cancelled);
        } else if (status === "unknown") {
          entry.unconfirmed = true;
          entry.cancellation?.resolve(unknown);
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
      if (update.phase === "disconnected") {
        entry.unconfirmed = true;
        entry.cancellation?.resolve(unknown);
      } else if (
        update.lastSettledInputCommandId === entry.commandId ||
        ((entry.whileRunning || entry.execution) &&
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
    for (const entry of pending.values()) entry.cancellation?.resolve(unknown);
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
  invalidate: () => void,
): Pick<DesktopAssistantHostPort, "stopExecution" | "takeOverComputerUse"> {
  return {
    async stopExecution(input) {
      invalidate();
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
    },
    async takeOverComputerUse(input) {
      invalidate();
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
