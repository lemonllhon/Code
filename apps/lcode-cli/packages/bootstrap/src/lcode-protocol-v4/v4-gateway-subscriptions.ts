import type { ConversationTopicFrame } from "@lcode/shared/lcode-protocol-v4";
import {
  DELIVERY_PROFILES,
  parseConversationTopic,
  parseSessionsIndexTopic,
  parseWorkspaceConfigTopic,
  v4ConversationSubscribeParamsSchema,
  v4ConversationUnsubscribeParamsSchema,
} from "@lcode/shared/lcode-protocol-v4";
import { type V4SubscribeDispatchResult } from "./v4-gateway-contract.js";
import { type V4GatewayState } from "./v4-gateway-state.js";
import { V4SubscribeSessionUnavailableError } from "./cold-session-resume.js";
import { hasLiveConversation } from "./v4-gateway-publishers.js";
import {
  cancelDeferredPrewarm,
  ensureColdReadyPublisher,
  scheduleDeferredPrewarm,
} from "./v4-gateway-cold-ready.js";
import { hydratePublisher } from "./v4-gateway-hydration.js";
import { scheduleRawGapRecovery } from "./v4-gateway-ingest.js";
import { scheduleFlush, subscribeDispatch, subscriptionRouteKey } from "./v4-gateway-delivery.js";

/** v4/conversation/subscribe：裁决 + server 内部 initial frame，公共响应由 server 只取 ACK。 */
export async function subscribe(
  gateway: Parameters<typeof ensureColdReadyPublisher>[0] &
    Parameters<typeof scheduleDeferredPrewarm>[0] &
    Parameters<typeof scheduleRawGapRecovery>[0] &
    Pick<V4GatewayState, "disconnectedSessionIds">,
  rawParams: unknown,
): Promise<V4SubscribeDispatchResult<ConversationTopicFrame>> {
  const dispatch = await subscribeReserved(gateway, rawParams);
  dispatch.commit();
  return dispatch;
}

export async function subscribeReserved(
  gateway: Parameters<typeof subscribe>[0],
  rawParams: unknown,
): Promise<V4SubscribeDispatchResult<ConversationTopicFrame>> {
  const params = v4ConversationSubscribeParamsSchema.parse(rawParams);
  const sessionId = parseConversationTopic(params.topic);
  if (sessionId === null) {
    throw new Error(`Unsupported topic: ${params.topic}`);
  }
  const previous = gateway.publishers.get(sessionId)?.getSnapshot();
  const wasBlocked = Boolean(
    previous?.workflowOwnerUnavailable || previous?.worktreeRecoveryRequired,
  );
  if (params.workspace)
    await gateway.host.validateConversationReadScope?.(sessionId, params.workspace, wasBlocked);
  const isLiveConversation = hasLiveConversation(gateway, sessionId);
  gateway.host.onDebug?.(
    `subscribe conversation session=${sessionId} coldResume=${String(!isLiveConversation)}`,
  );
  // Hydration：首次订阅时从权威来源重建投影。
  // - 无 publisher（cold）→ 建 + 重放。
  // - 有 publisher 但事件日志覆盖不了 transcript（fork child：resume 的 ingest 抢先
  //   建了个只含 fork 事件的 cold publisher）→ 用 transcript 合成**重建**。
  // - 有 publisher 且事件日志完整（流式 live）→ 保留，重放会双计且打断流。
  const restoreStartedAt = performance.now();
  const existingReady = gateway.readyFlights.get(sessionId);
  const reuseBlockedHistory = wasBlocked && !isLiveConversation && !params.retryWorkflowExecution;
  const existingDeferredPublisher =
    !isLiveConversation &&
    !wasBlocked &&
    !params.retryWorkflowExecution &&
    !existingReady &&
    gateway.deferredActivations.has(sessionId) &&
    !gateway.deferredActivations.get(sessionId)?.checkoutOnly &&
    gateway.hydratedSessions.has(sessionId)
      ? gateway.publishers.get(sessionId)
      : undefined;
  const warmDeferredProjection =
    existingDeferredPublisher !== undefined &&
    existingDeferredPublisher.getDroppedContentStreamEventCount() === 0;
  let publisher;
  if (warmDeferredProjection) {
    const priorDeferred = gateway.deferredActivations.get(sessionId);
    gateway.deferredActivations.set(sessionId, {
      resumeThoughtLevel: params.resumeThoughtLevel ?? priorDeferred?.resumeThoughtLevel,
      workspace: params.workspace ?? priorDeferred?.workspace,
    });
    publisher = existingDeferredPublisher;
  } else if (existingReady) {
    publisher = await existingReady;
  } else if (
    !isLiveConversation &&
    !wasBlocked &&
    !params.retryWorkflowExecution &&
    gateway.host.observeColdSessionForRead
  ) {
    // Read-First 冷订阅：先以 <2ms 只读预检确认无 worktree/workflow 阻塞风险，
    // 普通历史会话直接构建只读投影交付首帧，将重型 runtime 激活延后到首个写命令。
    const observation = await gateway.host.observeColdSessionForRead(sessionId, params.workspace);
    if (observation.status === "notFound") {
      throw new V4SubscribeSessionUnavailableError(
        sessionId,
        "fault.subscribe.sessionNotFound",
        `Session is not active and not persisted: ${sessionId}`,
      );
    }
    if (observation.status === "deferred" || observation.status === "observed") {
      if (observation.status === "deferred") {
        gateway.deferredActivations.set(sessionId, {
          resumeThoughtLevel: params.resumeThoughtLevel,
          workspace: params.workspace,
        });
      }
      publisher = await hydratePublisher(gateway, sessionId, undefined, false, params.workspace);
      if (!hasLiveConversation(gateway, sessionId)) {
        gateway.detachedTerminalAt.set(sessionId, gateway.now());
      }
      if (observation.status === "deferred") publisher.recordColdResumeMs(0);
    } else {
      publisher = await ensureColdReadyPublisher(
        gateway,
        sessionId,
        params.resumeThoughtLevel,
        params.workspace,
      );
    }
  } else if ((!isLiveConversation || wasBlocked) && !reuseBlockedHistory) {
    publisher = await ensureColdReadyPublisher(
      gateway,
      sessionId,
      params.resumeThoughtLevel,
      params.workspace,
    );
  } else {
    publisher = await hydratePublisher(gateway, sessionId);
  }
  const isWarmSession = isLiveConversation || warmDeferredProjection;
  // 首次恢复的并发订阅可能加入另一 attachment 的 READY，需独立校验降级读权限。
  const current = publisher.getSnapshot();
  if (
    params.workspace &&
    !wasBlocked &&
    (current.workflowOwnerUnavailable || current.worktreeRecoveryRequired)
  )
    await gateway.host.validateConversationReadScope?.(sessionId, params.workspace, true);
  // 旧入口允许 UI 自选 deliveryProfile，桌面调用遗漏时还会默认成
  // replayable。现在只认 host attachment 注入的可信 clientMode。
  const profileName = params.clientMode === "desktop-continuous" ? "continuous" : "replayable";
  // 安全网：若末尾单一长轮跨越超过急切预取消息窗口，在首帧编码前补齐 wire 尾窗内
  // 残留的延迟 turnHeader 文件摘要，确保冷首帧与全量急切读取逐字节一致。
  await publisher.ensureFileChangeSummariesForRows(publisher.getWireSnapshotRows(profileName));
  const cliSessionRestoreMs = !isWarmSession
    ? Math.max(0, Math.round(performance.now() - restoreStartedAt))
    : undefined;
  const coldHydrationTiming = !isWarmSession ? publisher.getLastHydrationTiming() : null;
  // subscribeReserved 已构建 wire projection；若在它之后才开始计时，大会话的
  // 行过滤/窗口截断会落在 restore 与 encode 两段之外。起点必须覆盖构建与 physical encode。
  const initialFrameEncodeStartedAt = performance.now();
  const result = publisher.subscribeReserved({
    connectionId: params.connectionId,
    base: params.base,
    deliveryProfile: profileName,
  });
  const routeKey = subscriptionRouteKey(
    params.topic,
    result.ack.subscriptionId,
    params.connectionId,
  );
  let dispatch: V4SubscribeDispatchResult<ConversationTopicFrame>;
  try {
    dispatch = subscribeDispatch(gateway, result.ack, result.reservation, () => {
      const state = gateway.flushStates.get(routeKey);
      if (state) {
        scheduleFlush(gateway, routeKey, state, publisher);
        scheduleRawGapRecovery(gateway, sessionId, false);
        if (state.deliveryProfile === "continuous") {
          scheduleDeferredPrewarm(gateway, sessionId);
        }
      }
    });
    if (!result.reservation && profileName === "continuous") {
      const baseCommit = dispatch.commit;
      dispatch.commit = () => {
        const committed = baseCommit();
        if (committed) scheduleDeferredPrewarm(gateway, sessionId);
        return committed;
      };
    }
    dispatch.ack = {
      ...dispatch.ack,
      openTiming: {
        version: 1,
        ...(cliSessionRestoreMs !== undefined ? { cliSessionRestoreMs } : {}),
        ...coldHydrationTiming,
        initialFrameEncodeMs: Math.max(
          0,
          Math.round(performance.now() - initialFrameEncodeStartedAt),
        ),
        sessionRuntimeState: isWarmSession ? "warm" : "cold",
        snapshotRowCount: publisher.getSnapshot().rows.window.length,
      },
    };
  } catch (error) {
    // 重订 initial encode 失败时客户端仍持有旧 subId；replacement 必须
    // 原子 rollback，旧 publisher subscription 与 flush timer 都继续有效。
    result.rollback();
    throw error;
  }
  // encode 成功后 replacement 才 admission；此时再清旧调度状态，失败路径不碰旧 owner。
  for (const [staleRouteKey, staleState] of gateway.flushStates) {
    if (staleState.sessionId !== sessionId) continue;
    if (publisher.hasSubscription(staleState.subscriptionId, staleState.connectionId)) {
      continue;
    }
    if (staleState.timer) clearTimeout(staleState.timer);
    gateway.flushStates.delete(staleRouteKey);
  }
  gateway.disconnectedSessionIds.delete(sessionId);
  gateway.flushStates.set(routeKey, {
    sessionId,
    topic: params.topic,
    subscriptionId: result.ack.subscriptionId,
    connectionId: params.connectionId,
    deliveryProfile: profileName,
    flushWindowMs: DELIVERY_PROFILES[profileName].flushWindowMs,
    timer: null,
  });
  return dispatch;
}

/** v4/conversation/unsubscribe。 */
export function unsubscribe(
  gateway: Pick<
    V4GatewayState,
    "configPublishers" | "deferredPrewarmTimers" | "flushStates" | "indexPublishers" | "publishers"
  >,
  rawParams: unknown,
): void {
  const params = v4ConversationUnsubscribeParamsSchema.parse(rawParams);
  const sessionId = parseConversationTopic(params.topic);
  if (sessionId === null) {
    const workspaceId = parseSessionsIndexTopic(params.topic);
    if (workspaceId !== null) {
      gateway.indexPublishers
        .get(workspaceId)
        ?.unsubscribe(params.subscriptionId, params.connectionId);
      return;
    }
    const configWorkspaceId = parseWorkspaceConfigTopic(params.topic);
    if (configWorkspaceId !== null) {
      gateway.configPublishers
        .get(configWorkspaceId)
        ?.unsubscribe(params.subscriptionId, params.connectionId);
    }
    return;
  }
  const routeKey = subscriptionRouteKey(params.topic, params.subscriptionId, params.connectionId);
  const state = gateway.flushStates.get(routeKey);
  if (!state) return;
  if (state?.timer) clearTimeout(state.timer);
  gateway.flushStates.delete(routeKey);
  // 裸 subscriptionId 在不同 topic/connection 可碰撞；旧网关先按 subId
  // 反查再对三类 publisher 广撒网，会删掉别的连接。topic + connection 必须同时命中。
  const publisher = gateway.publishers.get(sessionId);
  publisher?.unsubscribe(params.subscriptionId, params.connectionId);
  const stillHasContinuousSubscriber =
    publisher !== undefined &&
    [...gateway.flushStates.values()].some(
      (s) =>
        s.sessionId === sessionId &&
        s.deliveryProfile === "continuous" &&
        publisher.hasSubscription(s.subscriptionId, s.connectionId),
    );
  if (!stillHasContinuousSubscriber) {
    cancelDeferredPrewarm(gateway, sessionId);
  }
}
