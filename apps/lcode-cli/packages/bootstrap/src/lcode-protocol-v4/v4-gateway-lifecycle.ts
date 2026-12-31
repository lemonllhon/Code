import type { SessionEvent } from "@lcode/contracts";
import { type V4GatewayState } from "./v4-gateway-state.js";
import { ProjectionEventCommitWaitError } from "./v4-gateway-errors.js";
import { ingest } from "./v4-gateway-ingest.js";
import { flushIndex } from "./v4-gateway-sessions-index.js";
import { deleteBinaryReadCacheEntry } from "./v4-gateway-binary-cache.js";
import { cancelDeferredPrewarm } from "./v4-gateway-cold-ready.js";
import { rejectProjectionEventWaiters } from "./v4-gateway-sequence.js";

/** detached subagent child 终态后无订阅者时，publisher 由低频 tick 释放前的保留时长。 */
export const DETACHED_CHILD_PUBLISHER_GRACE_MS = 120_000;

// 所有回收入口借用同一组资源；清理递归不会创建新的 owner 或补偿队列。
type SessionRuntimeCleanupState = Pick<
  V4GatewayState,
  | "attachmentUploads"
  | "binaryReadCache"
  | "binaryReadCacheBytes"
  | "controlReservations"
  | "detachedChildParent"
  | "detachedChildrenByParent"
  | "contentRepairs"
  | "detachedLiveSessions"
  | "detachedTerminalAt"
  | "deferredActivations"
  | "deferredPrewarmTimers"
  | "disconnectedSessionIds"
  | "flushStates"
  | "host"
  | "hydratedSessions"
  | "hydrationBuffers"
  | "hydrationInFlight"
  | "inbox"
  | "indexPublishers"
  | "localTtft"
  | "pausedConnections"
  | "projectionEventCommitWaiters"
  | "projectionFaultedSessions"
  | "publishers"
  | "rawSequenceStates"
  | "readyFlights"
  | "telemetryNormalizer"
>;

/**
 * subagent child 使用父 record 的外部 sink，但保留独立 session topic。显式登记这类
 * detached live session，避免把任意偶然存在的 cold publisher 都误判为运行中 child。
 */
export function ingestDetachedLiveSession(
  gateway: Parameters<typeof ingest>[0] &
    Pick<V4GatewayState, "detachedChildParent" | "detachedChildrenByParent">,
  sessionId: string,
  event: SessionEvent,
  parentSessionId?: string,
): void {
  if (!gateway.detachedLiveSessions.has(sessionId)) {
    gateway.host.onDebug?.(`register detached live child publisher session=${sessionId}`);
  }
  gateway.detachedLiveSessions.add(sessionId);
  if (parentSessionId && parentSessionId !== sessionId) {
    gateway.detachedChildParent.set(sessionId, parentSessionId);
    let children = gateway.detachedChildrenByParent.get(parentSessionId);
    if (!children) {
      children = new Set();
      gateway.detachedChildrenByParent.set(parentSessionId, children);
    }
    children.add(sessionId);
  }
  ingest(gateway, sessionId, event);
}

/**
 * 低频 tick 兜底：释放已终态、无订阅者、且没有自己 record 的 detached child publisher。
 * 释放后再被订阅走既有 cold resume（child 作为 subagent_child 持久化在 session store）。返回释放数。
 */
export function pruneDetachedChildPublishers(
  gateway: SessionRuntimeCleanupState,
  nowMs: number = Date.now(),
  graceMs: number = DETACHED_CHILD_PUBLISHER_GRACE_MS,
): number {
  let released = 0;
  for (const [childId, terminalAt] of Array.from(gateway.detachedTerminalAt)) {
    if (nowMs - terminalAt < graceMs) continue;
    if (gateway.host.sessionExists(childId)) continue;
    const publisher = gateway.publishers.get(childId);
    if (publisher?.hasSubscribers() || publisher?.getSnapshot().control.phase === "running")
      continue;
    // 只读 child 也有合法文件/反馈命令；READY 或在途动作未结束不能拆投影。
    if (
      gateway.readyFlights.has(childId) ||
      gateway.hydrationInFlight.has(childId) ||
      gateway.inbox.hasPinnedSessionState(childId)
    )
      continue;
    releaseDetachedChild(gateway, childId);
    released += 1;
  }
  return released;
}

export function releaseDetachedChild(gateway: SessionRuntimeCleanupState, childId: string): void {
  gateway.host.onDebug?.(`release detached live child publisher session=${childId}`);
  cleanupSessionRuntime(gateway, childId, { clearCommandInbox: false, notifyIndexRemoved: false });
}

/** 会话关闭：清 publisher 与其全部订阅调度；hydration 标记同清（重开走冷启动重建）；
 *  并从其 workspace index 移除该会话（session.removed 推给列表订阅者）。 */
export function disposeSession(gateway: SessionRuntimeCleanupState, sessionId: string): void {
  cleanupSessionRuntime(gateway, sessionId, {
    clearCommandInbox: false,
    notifyIndexRemoved: true,
  });
}

/**
 * 冷恢复失败回滚：
 * 原因：Read-First 冷订阅已注册 deferredActivations 与只读 publisher，Host 也已登记订阅路由；
 * 若后台预热或按需激活失败时调用 disposeSession，会误向 sessions-index 推送 session.removed，
 * 并一并删除 deferredActivations 与订阅流，导致后续 sendText 绕过冷激活直接落入 CommandInbox 报 proto.sessionNotFound。
 * 修复依据：当会话已持有延迟激活标记、已水合只读投影或活跃订阅者时，完整保留只读投影、订阅与 deferredActivations，
 * 仅清理本次失败尝试遗留的未提交 raw 事件缓冲与等待器；无既有冷投影时也仅静默清理运行态（不通知列表移除）。
 */
export function rollbackFailedSessionResume(
  gateway: SessionRuntimeCleanupState,
  sessionId: string,
): void {
  const hasColdProjection =
    gateway.deferredActivations.has(sessionId) ||
    gateway.hydratedSessions.has(sessionId) ||
    (gateway.publishers.get(sessionId)?.hasSubscribers() ?? false);
  if (hasColdProjection) {
    rejectProjectionEventWaiters(
      gateway,
      sessionId,
      new ProjectionEventCommitWaitError(
        "fault.projectionEventCommit.disposed",
        `conversation session resume failed while waiting for projection event commit: ${sessionId}`,
      ),
    );
    const rawSequenceState = gateway.rawSequenceStates.get(sessionId);
    if (rawSequenceState) {
      rawSequenceState.pendingByRawSeq.clear();
      rawSequenceState.recentRawEventsById.clear();
    }
    return;
  }
  cleanupSessionRuntime(gateway, sessionId, {
    clearCommandInbox: false,
    notifyIndexRemoved: false,
    // 候选运行时回滚仍在当前 READY 内。保留单飞直到分支恢复资格核验结束，真正释放时仍立即撤销。
    preserveReadyFlight: true,
  });
}

/**
 * Resident 容量去激活：与 disposeSession 相同的内存运行态清理，但**不**从 sessions-index
 * 移除会话（不发 session.removed）——去激活是纯内存优化，侧边栏列表项必须原样
 * 保留，再次订阅经冷恢复透明重建。
 */
export function deactivateSession(gateway: SessionRuntimeCleanupState, sessionId: string): void {
  cleanupSessionRuntime(gateway, sessionId, {
    clearCommandInbox: true,
    notifyIndexRemoved: false,
  });
}

/**
 * Resident 回收纯预检：调用方可在拆 runtime event subscription 前拒绝不安全回收。
 * deactivateSession 内仍复用同一校验，防止未来新增调用方绕过执行面 preflight。
 */
export function assertSessionRuntimeDeactivatable(
  gateway: Pick<V4GatewayState, "inbox">,
  sessionId: string,
): void {
  if (!gateway.inbox.hasPinnedSessionState(sessionId)) return;
  throw new Error(`Session command inbox is still pinned: ${sessionId}`);
}

/** Resident 回收判定：该会话是否还有 conversation 订阅者（桌面 tab / 手机 remote）。 */
export function hasConversationSubscribers(
  gateway: Pick<V4GatewayState, "publishers">,
  sessionId: string,
): boolean {
  return gateway.publishers.get(sessionId)?.hasSubscribers() ?? false;
}

/**
 * 内存诊断计数器。只读 size，不触碰状态。
 * detachedLive 用于观察子 session publisher 是否随父 session 释放。
 */
export function collectMemoryDiagnostics(
  gateway: Pick<
    V4GatewayState,
    "detachedLiveSessions" | "detachedTerminalAt" | "publishers" | "rawSequenceStates"
  >,
): Record<string, number> {
  return {
    publishers: gateway.publishers.size,
    detachedLive: gateway.detachedLiveSessions.size,
    detachedTerminal: gateway.detachedTerminalAt.size,
    rawSeqStates: gateway.rawSequenceStates.size,
  };
}

export function cleanupSessionRuntime(
  gateway: SessionRuntimeCleanupState,
  sessionId: string,
  options: {
    clearCommandInbox: boolean;
    notifyIndexRemoved: boolean;
    preserveReadyFlight?: boolean;
  },
): void {
  if (options.clearCommandInbox) {
    // 清掉 in-flight/live 命令会破坏幂等与 FIFO。resident facts 已在回收前
    // 拦截；若这里仍命中，必须在拆 publisher 之前失败，不能留下半清状态。
    assertSessionRuntimeDeactivatable(gateway, sessionId);
  }
  rejectProjectionEventWaiters(
    gateway,
    sessionId,
    new ProjectionEventCommitWaitError(
      "fault.projectionEventCommit.disposed",
      `conversation session disposed while waiting for projection event commit: ${sessionId}`,
    ),
  );
  gateway.attachmentUploads.clearSession(sessionId);
  for (const [key, entry] of gateway.binaryReadCache) {
    if (entry.sessionId === sessionId) deleteBinaryReadCacheEntry(gateway, key);
  }
  if (options.notifyIndexRemoved) {
    // 先取 workspaceId（会话 record 还在时），把 session.removed 推给列表订阅者。
    try {
      const workspaceId = gateway.host.getSessionWorkspaceId?.(sessionId) ?? null;
      if (workspaceId !== null) {
        const indexPublisher = gateway.indexPublishers.get(workspaceId);
        // 无订阅者时也必须先更新 projection，避免已有 publisher 在下次
        // subscribe 的 snapshot 中复活已删除会话；flushIndex 对空订阅自然 no-op。
        if (indexPublisher?.removeSession(sessionId)) {
          flushIndex(gateway, workspaceId);
        }
      } else {
        // 原因：单任务物理删除不会销毁存活的 Workspace Agent；若目标会话处于冷态（已从 resident 池去激活），
        // getSessionWorkspaceId 返回 null，已建好的 indexPublishers 种子中仍保留该会话摘要。
        // 修复依据：遍历现有 indexPublishers.keys() 移除该 sessionId 并 flush session.removed。
        for (const id of gateway.indexPublishers.keys()) {
          if (gateway.indexPublishers.get(id)?.removeSession(sessionId)) {
            flushIndex(gateway, id);
          }
        }
      }
    } catch (error) {
      gateway.host.onError?.("v4.sessionsIndex.remove", error);
    }
  }
  for (const [routeKey, state] of gateway.flushStates) {
    if (state.sessionId !== sessionId) continue;
    if (state.timer) clearTimeout(state.timer);
    gateway.flushStates.delete(routeKey);
  }
  gateway.publishers.delete(sessionId);
  gateway.hydratedSessions.delete(sessionId);
  const hydrationBuffer = gateway.hydrationBuffers.get(sessionId);
  if (hydrationBuffer) hydrationBuffer.cancelled = true;
  gateway.hydrationBuffers.delete(sessionId);
  gateway.hydrationInFlight.delete(sessionId);
  if (!options.preserveReadyFlight) gateway.readyFlights.delete(sessionId);
  gateway.rawSequenceStates.delete(sessionId);
  if (
    options.clearCommandInbox ||
    (options.notifyIndexRemoved && !gateway.inbox.hasPinnedSessionState(sessionId))
  ) {
    gateway.inbox.clearSession(sessionId);
  }
  gateway.telemetryNormalizer.clearSession(sessionId);
  gateway.detachedLiveSessions.delete(sessionId);
  gateway.contentRepairs.delete(sessionId);
  gateway.projectionFaultedSessions.delete(sessionId);
  // detached child 归属清理：自己作为 child 从父表摘除；作为父则连带释放没有 record 的 child。
  gateway.detachedTerminalAt.delete(sessionId);
  gateway.deferredActivations.delete(sessionId);
  cancelDeferredPrewarm(gateway, sessionId);
  gateway.disconnectedSessionIds.delete(sessionId);
  const parentId = gateway.detachedChildParent.get(sessionId);
  if (parentId !== undefined) {
    gateway.detachedChildParent.delete(sessionId);
    const siblings = gateway.detachedChildrenByParent.get(parentId);
    siblings?.delete(sessionId);
    if (siblings && siblings.size === 0) gateway.detachedChildrenByParent.delete(parentId);
    // 根因：detached child 的非瞬态事件共享写入父会话 InMemorySessionEventStore，此前释放 publisher 时未同步删除，导致 eventRows 单调累积。
    gateway.host.releaseDetachedSessionEvents?.(parentId, sessionId);
  }
  const children = gateway.detachedChildrenByParent.get(sessionId);
  if (children) {
    gateway.detachedChildrenByParent.delete(sessionId);
    for (const childId of children) {
      gateway.detachedChildParent.delete(childId);
      gateway.host.releaseDetachedSessionEvents?.(sessionId, childId);
      if (gateway.host.sessionExists(childId)) continue;
      releaseDetachedChild(gateway, childId);
    }
  }
}

export function dispose(
  gateway: Pick<
    V4GatewayState,
    | "attachmentPruneTimer"
    | "attachmentUploads"
    | "binaryReadCache"
    | "binaryReadCacheBytes"
    | "coldResume"
    | "configPublishers"
    | "detachedChildParent"
    | "detachedChildrenByParent"
    | "contentRepairs"
    | "detachedLiveSessions"
    | "detachedTerminalAt"
    | "deferredActivations"
    | "deferredPrewarmTimers"
    | "disconnectedSessionIds"
    | "disposed"
    | "flushStates"
    | "hydratedSessions"
    | "hydrationBuffers"
    | "hydrationInFlight"
    | "indexPublishers"
    | "localTtft"
    | "pausedConnections"
    | "projectionEventCommitWaiters"
    | "projectionFaultedSessions"
    | "publishers"
    | "rawSequenceStates"
    | "readyFlights"
    | "telemetryEventIds"
  >,
): void {
  gateway.disposed = true;
  gateway.localTtft.clear();
  for (const sessionId of gateway.projectionEventCommitWaiters.keys()) {
    rejectProjectionEventWaiters(
      gateway,
      sessionId,
      new ProjectionEventCommitWaitError(
        "fault.projectionEventCommit.gatewayDisposed",
        "conversation gateway disposed while waiting for projection event commit",
      ),
    );
  }
  clearInterval(gateway.attachmentPruneTimer);
  gateway.attachmentUploads.clear();
  gateway.binaryReadCache.clear();
  gateway.binaryReadCacheBytes = 0;
  for (const state of gateway.flushStates.values()) {
    if (state.timer) clearTimeout(state.timer);
  }
  gateway.flushStates.clear();
  gateway.publishers.clear();
  gateway.hydratedSessions.clear();
  for (const buffer of gateway.hydrationBuffers.values()) buffer.cancelled = true;
  gateway.hydrationBuffers.clear();
  gateway.hydrationInFlight.clear();
  gateway.readyFlights.clear();
  gateway.rawSequenceStates.clear();
  gateway.telemetryEventIds.clear();
  gateway.detachedLiveSessions.clear();
  gateway.contentRepairs.clear();
  gateway.detachedChildParent.clear();
  gateway.detachedChildrenByParent.clear();
  gateway.detachedTerminalAt.clear();
  gateway.deferredActivations.clear();
  for (const timer of gateway.deferredPrewarmTimers.values()) clearTimeout(timer);
  gateway.deferredPrewarmTimers.clear();
  gateway.projectionFaultedSessions.clear();
  gateway.coldResume.clear();
  gateway.indexPublishers.dispose();
  gateway.configPublishers.clear();
  gateway.pausedConnections.clear();
}
