import {
  resolveWorktreeBindingHealthKind,
  worktreeBindingFaultSchema,
  type LCodeWorkspaceRef,
} from "@lcode/shared";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import { hydratePublisher, type HydrationGateway } from "./v4-gateway-hydration.js";
import { tryReuseDeferredHydratedPublisher } from "./v4-gateway-publishers.js";
import { publishCurrentSummaryToIndex } from "./v4-gateway-sessions-index.js";
import { type V4GatewayState } from "./v4-gateway-state.js";
import { V4SubscribeSessionUnavailableError } from "./cold-session-resume.js";
import { sourceCheckoutFailureCode } from "./commands/checkout-input-recovery.js";

export function resumeActivationFault(error: unknown, sessionId: string) {
  if (
    !(error instanceof V4SubscribeSessionUnavailableError) ||
    error.sessionId !== sessionId ||
    error.reasonCode !== "fault.subscribe.resumeFailed"
  )
    return undefined;
  const cause = error.cause;
  // 受管树与源目录的修复权限不同。含冲突字段的故障不能退回源目录分支确认。
  if (
    cause instanceof Error &&
    "reasonCode" in cause &&
    typeof cause.reasonCode === "string" &&
    resolveWorktreeBindingHealthKind(cause.reasonCode)
  ) {
    const fault = worktreeBindingFaultSchema.safeParse(cause);
    return fault.success ? fault.data : undefined;
  }
  const reasonCode = sourceCheckoutFailureCode(cause);
  return reasonCode ? { reasonCode, message: error.message } : undefined;
}

export type ColdReadyGateway = HydrationGateway &
  Pick<
    V4GatewayState,
    | "coldResume"
    | "deferredActivations"
    | "deferredPrewarmTimers"
    | "detachedTerminalAt"
    | "readyFlights"
  >;

export function cancelDeferredPrewarm(
  gateway: Pick<V4GatewayState, "deferredPrewarmTimers">,
  sessionId: string,
): void {
  const timer = gateway.deferredPrewarmTimers.get(sessionId);
  if (timer !== undefined) {
    clearTimeout(timer);
    gateway.deferredPrewarmTimers.delete(sessionId);
  }
}

/**
 * 根因：Read-First 冷打开仅水合 UI 快照，把 SQLite 历史/文件状态恢复推迟到用户点击发送，
 * 导致用户在阅读和输入期间后台完全空闲，发送瞬间额外阻塞约 0.8s~1s。
 * 修复依据：仅对 desktop-continuous 活跃订阅在首帧提交后做短延迟防抖后台预热，复用单飞
 * ensureColdReadyPublisher 与宿主常驻池操作租约；快速切走退订或命令提前到达时立即取消定时器。
 */
export function scheduleDeferredPrewarm(
  gateway: ColdReadyGateway &
    Pick<V4GatewayState, "deferredPrewarmDelayMs" | "disposed" | "flushStates">,
  sessionId: string,
): void {
  const delayMs = gateway.deferredPrewarmDelayMs;
  if (delayMs === undefined || delayMs < 0 || gateway.disposed) return;
  if (
    gateway.host.sessionExists(sessionId) ||
    !gateway.deferredActivations.has(sessionId) ||
    gateway.readyFlights.has(sessionId) ||
    gateway.deferredPrewarmTimers.has(sessionId)
  ) {
    return;
  }
  const timer = setTimeout(() => {
    gateway.deferredPrewarmTimers.delete(sessionId);
    if (
      gateway.disposed ||
      gateway.host.sessionExists(sessionId) ||
      gateway.readyFlights.has(sessionId)
    ) {
      return;
    }
    const deferred = gateway.deferredActivations.get(sessionId);
    if (!deferred) return;
    const publisher = gateway.publishers.get(sessionId);
    const hasContinuousSubscriber =
      publisher !== undefined &&
      [...gateway.flushStates.values()].some(
        (s) =>
          s.sessionId === sessionId &&
          s.deliveryProfile === "continuous" &&
          publisher.hasSubscription(s.subscriptionId, s.connectionId),
      );
    if (!hasContinuousSubscriber) return;
    void (async () => {
      const releaseLease = gateway.host.acquireBackgroundActivationLease
        ? await gateway.host.acquireBackgroundActivationLease(sessionId)
        : () => {};
      if (!releaseLease) return;
      try {
        if (
          gateway.disposed ||
          gateway.host.sessionExists(sessionId) ||
          !gateway.deferredActivations.has(sessionId)
        ) {
          return;
        }
        const latestDeferred = gateway.deferredActivations.get(sessionId);
        await ensureColdReadyPublisher(
          gateway,
          sessionId,
          latestDeferred?.resumeThoughtLevel,
          latestDeferred?.workspace,
        );
      } catch (error) {
        gateway.host.onError?.("v4.subscribe.deferredPrewarm", error, { sessionId });
      } finally {
        releaseLease();
      }
    })();
  }, delayMs);
  (timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
  gateway.deferredPrewarmTimers.set(sessionId, timer);
}

/**
 * 冷恢复 READY 只在明确需要 activation 的入口创建；hydratePublisher 保持 projection-only。
 * 注册 promise 早于 activation，避免 record 提前入册后并发 command/query 越过恢复水位。
 */
export function ensureColdReadyPublisher(
  gateway: ColdReadyGateway,
  sessionId: string,
  resumeThoughtLevel?: string,
  workspace?: LCodeWorkspaceRef,
  origin?: "scopedSend",
): Promise<ConversationTopicPublisher> {
  cancelDeferredPrewarm(gateway, sessionId);
  const existingFlight = gateway.readyFlights.get(sessionId);
  if (existingFlight) return existingFlight;
  // 先登记同一个 READY，再开始所有耗时工作。
  const operation: Promise<ConversationTopicPublisher> = Promise.resolve().then(async () => {
    // 查询可能已建历史投影。先等该投影收口，实际恢复后再补 live config 和事件源。
    await gateway.hydrationInFlight.get(sessionId)?.catch(() => undefined);
    const deferred = gateway.deferredActivations.get(sessionId);
    if (deferred?.checkoutOnly) gateway.deferredActivations.delete(sessionId);
    const wasDeferred = gateway.deferredActivations.has(sessionId);
    const resumeStartedAt = performance.now();
    let outcome;
    try {
      outcome = await gateway.coldResume.ensureResumed(sessionId, resumeThoughtLevel, workspace);
    } catch (error) {
      // rowsRange 不产生订阅。仅受信发送被分支变化拒绝后才补做只读预检，避免正常发送重复读取历史。
      const isCurrent = () =>
        !gateway.disposed &&
        gateway.readyFlights.get(sessionId) === operation &&
        !gateway.deferredActivations.has(sessionId) &&
        !gateway.host.sessionExists(sessionId);
      if (
        origin === "scopedSend" &&
        workspace &&
        !wasDeferred &&
        resumeActivationFault(error, sessionId)?.reasonCode === "SOURCE_CHECKOUT_CHANGED" &&
        gateway.host.loadPersistedEvents &&
        isCurrent() &&
        (await gateway.host.observeColdSessionForRead?.(sessionId, workspace))?.status ===
          "deferred" &&
        isCurrent()
      ) {
        const history = await hydratePublisher(gateway, sessionId, undefined, false, workspace);
        if (isCurrent() && gateway.publishers.get(sessionId) === history) {
          gateway.deferredActivations.set(sessionId, { workspace, checkoutOnly: true });
          gateway.detachedTerminalAt.set(sessionId, gateway.now());
        }
      }
      throw error;
    }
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
