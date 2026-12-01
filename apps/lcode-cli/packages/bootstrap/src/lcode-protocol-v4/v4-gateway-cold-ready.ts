import type { LCodeWorkspaceRef } from "@lcode/shared";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { hydratePublisher, type HydrationGateway } from "./v4-gateway-hydration.js";
import { tryReuseDeferredHydratedPublisher } from "./v4-gateway-publishers.js";
import { publishCurrentSummaryToIndex } from "./v4-gateway-sessions-index.js";
import { type V4GatewayState } from "./v4-gateway-state.js";

export type ColdReadyGateway = HydrationGateway &
  Pick<
    V4GatewayState,
    "coldResume" | "deferredActivations" | "detachedTerminalAt" | "readyFlights"
  >;

/**
 * 冷恢复 READY 只在明确需要 activation 的入口创建；hydratePublisher 保持 projection-only。
 * 注册 promise 早于 activation，避免 record 提前入册后并发 command/query 越过恢复水位。
 */
export function ensureColdReadyPublisher(
  gateway: ColdReadyGateway,
  sessionId: string,
  resumeThoughtLevel?: string,
  workspace?: LCodeWorkspaceRef,
): Promise<ConversationTopicPublisher> {
  const existingFlight = gateway.readyFlights.get(sessionId);
  if (existingFlight) return existingFlight;
  // 先登记同一个 READY，再开始所有耗时工作。
  const operation = Promise.resolve().then(async () => {
    // 查询可能已建历史投影。先等该投影收口，实际恢复后再补 live config 和事件源。
    await gateway.hydrationInFlight.get(sessionId)?.catch(() => undefined);
    const wasDeferred = gateway.deferredActivations.has(sessionId);
    const resumeStartedAt = performance.now();
    const outcome = await gateway.coldResume.ensureResumed(
      sessionId,
      resumeThoughtLevel,
      workspace,
    );
    const cliResumeMs = Math.max(0, Math.round(performance.now() - resumeStartedAt));
    const blockers = outcome.status === "observed" ? outcome : undefined;
    const previous = gateway.publishers.get(sessionId)?.getSnapshot();
    const recoveryChanged =
      previous?.workflowOwnerUnavailable !== blockers?.workflowOwnerUnavailable ||
      previous?.worktreeRecoveryRequired !== blockers?.worktreeRecoveryRequired;
    const reused = tryReuseDeferredHydratedPublisher(gateway, sessionId, {
      wasDeferred,
      resumed: outcome.status === "resumed",
      recoveryChanged,
      persistedMessagesReloadRequired:
        outcome.status === "resumed" ? outcome.persistedMessagesReloadRequired : undefined,
      cliResumeMs,
    });
    if (reused) {
      publishCurrentSummaryToIndex(gateway, sessionId);
      return reused;
    }
    const publisher = await hydratePublisher(
      gateway,
      sessionId,
      outcome.persistedMessages,
      recoveryChanged ||
        (outcome.status === "resumed" && gateway.detachedTerminalAt.has(sessionId)),
      workspace,
      // 阻塞态切换后，旧 replay base 即使有相同 seq 也必须取新快照。
      recoveryChanged
        ? {
            logEpoch: gateway.createLogEpoch(sessionId),
            workflowOwnerUnavailable: blockers?.workflowOwnerUnavailable,
            worktreeRecoveryRequired: blockers?.worktreeRecoveryRequired,
          }
        : undefined,
    );
    publisher.recordColdResumeMs(cliResumeMs);
    gateway.coldResume.markObservedReady(sessionId, outcome);
    if (outcome.status === "resumed") {
      gateway.detachedTerminalAt.delete(sessionId);
      gateway.deferredActivations.delete(sessionId);
    }
    return publisher;
  });
  gateway.readyFlights.set(sessionId, operation);
  // 成功和失败都由同一清理函数释放；不创建会重复传播 rejection 的派生 promise。
  const clear = () => {
    if (gateway.readyFlights.get(sessionId) === operation) gateway.readyFlights.delete(sessionId);
  };
  void operation.then(clear, clear);
  return operation;
}
