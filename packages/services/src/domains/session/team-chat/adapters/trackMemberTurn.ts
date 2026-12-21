import { textFromLCodeMessageParts, type LCodeSessionStateSnapshot } from "@lcode/shared";
import type {
  ILCodeAgentService,
  LCodeAgentSessionTarget,
} from "#src/domains/session/agent-host/lcodeAgent.js";
import type { MemberTurnRunRequest, MemberTurnRunResult } from "../app/ports.js";
import { isRateLimitFailure } from "../domain/protocol.js";
import { TEAM_OBSERVER_CLOSED } from "../app/ports.js";
import {
  collectAssistantOutput,
  describePendingApproval,
  extractLiveTurnProgress,
  hasMemberTurnSettled,
  memberResumeBlocker,
  memberTurnBusy,
  type memberTurnBaseline,
} from "./sessionSnapshotHelpers.js";
import { locateObservedTurn, unconfirmedTurn } from "./memberTurnObservation.js";

const FLOOR_YIELD_MS = 15_000;
const POLL_INTERVAL_MS = 350;
const LIVE_PROGRESS_MIN_INTERVAL_MS = 250;

/** 群发言权与 CLI 轮次的生命周期独立。原任务在运行、审批或工具调用中时必须持续跟踪。 */
export async function trackMemberTurn(input: {
  request: MemberTurnRunRequest;
  target: LCodeAgentSessionTarget;
  agent: ILCodeAgentService;
  baseline: ReturnType<typeof memberTurnBaseline>;
  initial?: LCodeSessionStateSnapshot;
  startedAt: number;
  stop: () => Promise<void>;
}): Promise<MemberTurnRunResult> {
  const { request, target, agent, baseline } = input;
  const { sessionId } = target;
  const seenApprovals = new Set<string>();
  let yielded = Boolean(request.observeTurn);
  let observedRunning = false;
  let lastLiveSig = "thinking::0";
  let lastLiveEmitAt = Date.now();
  let pending = input.initial;
  let messageId = request.observeTurn?.messageId;
  const unknown = () => unconfirmedTurn(sessionId, messageId);
  const yieldTimer = yielded
    ? undefined
    : setTimeout(() => {
        yielded = true;
        if (!request.signal.aborted) request.onYieldFloor?.();
      }, FLOOR_YIELD_MS);
  try {
    for (;;) {
      if (request.signal.aborted) {
        if (request.signal.reason !== TEAM_OBSERVER_CLOSED) await input.stop();
        return { sessionId, text: "", cancelled: true };
      }
      let snapshot: LCodeSessionStateSnapshot;
      try {
        snapshot = pending ?? (await agent.readSession(target));
        pending = undefined;
      } catch {
        // sendText 已受理。无法读取只能保留观察断点，禁止当作未发送再次派发。
        return unknown();
      }
      if (request.signal.aborted) continue;
      const previousId = messageId;
      if (!request.observeTurn && !messageId) {
        const original = snapshot.messages
          .slice(baseline.messageCount)
          .find(
            ({ info, parts }) =>
              info.role === "user" &&
              !info.synthetic &&
              info.sessionId === sessionId &&
              textFromLCodeMessageParts(parts) === request.prompt,
          );
        messageId = original?.info.messageId;
      }
      const observed =
        request.observeTurn || messageId
          ? locateObservedTurn(snapshot, request, messageId)
          : undefined;
      if (request.observeTurn || messageId) {
        if (!observed || memberResumeBlocker(snapshot, target, request.room.project))
          return unknown();
        if (previousId !== observed.messageId) {
          request.onMessageObserved?.(observed.messageId);
        }
        messageId = observed.messageId;
      }
      const startedAt = observed?.startedAt ?? input.startedAt;
      // 原回复后的后台通知可能在跑其他任务，不能把它的审批、失败或回复转给本次邀请。
      if (!observed?.background) {
        for (const interactionId of snapshot.runtime.pendingRequestIds ?? []) {
          if (seenApprovals.has(interactionId)) continue;
          seenApprovals.add(interactionId);
          const described = describePendingApproval(
            snapshot,
            interactionId,
            request.member.displayName,
          );
          request.onApprovalRequired?.({
            childSessionId: sessionId,
            interactionId,
            title: described.title,
            detail: described.detail,
            riskLevel: described.riskLevel,
          });
        }
      }
      const busy = memberTurnBusy(snapshot);
      if (busy) observedRunning = true;
      const settled =
        observed?.background ||
        (request.observeTurn ? !busy : hasMemberTurnSettled(snapshot, baseline, observedRunning));
      if (settled) {
        if ((request.observeTurn || observed?.background) && !observed?.complete) return unknown();
        const output = collectAssistantOutput(
          observed?.answers ?? snapshot.messages,
          observed ? 0 : baseline.messageCount,
          startedAt,
          yielded,
          !observed?.background && snapshot.projection.status === "error"
            ? snapshot.projection.lastError
            : undefined,
        );
        if (request.observeTurn && (output.errorCode || output.errorMessage || !output.text))
          return unknown();
        const rateLimited = isRateLimitFailure(output.errorCode, output.errorMessage);
        return { sessionId, ...output, ...(rateLimited ? { rateLimited: true } : {}) };
      }
      if (request.onLiveProgress) {
        const progress = extractLiveTurnProgress(
          observed ? { ...snapshot, messages: observed.answers } : snapshot,
          observed ? 0 : baseline.messageCount,
          startedAt,
        );
        const toolsKey = progress.activeTools.join(",");
        const sig = `${progress.phase}:${toolsKey}:${progress.toolCount}:${progress.text.length}`;
        const phaseOrToolsChanged = !lastLiveSig.startsWith(`${progress.phase}:${toolsKey}:`);
        const nowMs = Date.now();
        if (
          sig !== lastLiveSig &&
          (phaseOrToolsChanged || nowMs - lastLiveEmitAt >= LIVE_PROGRESS_MIN_INTERVAL_MS)
        ) {
          lastLiveSig = sig;
          lastLiveEmitAt = nowMs;
          request.onLiveProgress(progress);
        }
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  } finally {
    clearTimeout(yieldTimer);
  }
}
