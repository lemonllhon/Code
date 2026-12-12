import type { SessionEvent, TargetChangedPayload } from "@lcode/contracts";
import type { ConversationSnapshot } from "@lcode/shared/lcode-protocol-v4";
import { SessionEventType } from "@lcode/contracts";
import { ProjectionPayloadTooLargeError } from "./conversation-topic-publisher.js";
import { type V4GatewayState } from "./v4-gateway-state.js";
import { ProjectionEventCommitWaitError } from "./v4-gateway-errors.js";
import { ensurePublisher, recordDetachedTurnLifecycle } from "./v4-gateway-publishers.js";
import { fanOutToIndex } from "./v4-gateway-sessions-index.js";
import {
  normalizeRuntimeEventSequence,
  resolveProjectionEventCommit,
  rejectProjectionEventCommit,
} from "./v4-gateway-sequence.js";
import { scheduleFlush } from "./v4-gateway-delivery.js";
import { isExecutionModelComplete, observeContentRepair } from "./v4-gateway-content-repair.js";

const MAX_TELEMETRY_EVENT_IDS = 2_000;

/** session entry 状态变更后的轻量 metadata 更新，不重放 conversation event。 */
export function updateSharedContextImport(
  gateway: Pick<
    V4GatewayState,
    | "controlReservations"
    | "flushStates"
    | "host"
    | "localTtft"
    | "pausedConnections"
    | "publishers"
  >,
  sessionId: string,
  source: ConversationSnapshot["sharedContextImport"],
): void {
  const publisher = gateway.publishers.get(sessionId);
  if (!publisher) return;
  publisher.seedSharedContextImport(source);
  for (const [routeKey, state] of gateway.flushStates) {
    if (state.sessionId === sessionId) scheduleFlush(gateway, routeKey, state, publisher);
  }
}

type IngestGateway = Pick<
  V4GatewayState,
  | "controlReservations"
  | "createLogEpoch"
  | "cuaPermissionNormalizer"
  | "disposed"
  | "flushStates"
  | "host"
  | "hydratedSessions"
  | "hydrationBuffers"
  | "inbox"
  | "indexPublishers"
  | "localTtft"
  | "now"
  | "pausedConnections"
  | "projectionEventCommitWaiters"
  | "projectionFaultedSessions"
  | "publishers"
  | "rawSequenceStates"
  | "telemetryEventIds"
  | "telemetryNormalizer"
> &
  Parameters<typeof observeContentRepair>[0];

/** 权威事件入口：投影推进 + 各订阅者按 profile.flushWindowMs 调度打帧。 */
export function ingest(gateway: IngestGateway, sessionId: string, event: SessionEvent): void {
  if (gateway.disposed) return;
  const hydrationBuffer = gateway.hydrationBuffers.get(sessionId);
  if (hydrationBuffer) {
    const eventId = String(event.id);
    if (hydrationBuffer.eventIds.has(eventId)) return;
    // 先记 raw fact；它可能因前序尚未到而暂时不进 publisher。
    hydrationBuffer.eventIds.add(eventId);
    hydrationBuffer.rawEvents.push(event);
  }
  const current = gateway.rawSequenceStates.get(sessionId);
  const previousCursor = current?.sourceEventSeq;
  const eventId = String(event.id);
  if (!current?.failedEventById.has(eventId)) emitLiveTelemetryFact(gateway, sessionId, event);
  const wasSeen = current?.seenEventIds.has(eventId);
  for (const normalizedEvent of normalizeRuntimeEventSequence(gateway, sessionId, event)) {
    try {
      gateway.localTtft.event(sessionId, normalizedEvent);
    } catch (error) {
      try {
        gateway.host.onError?.("v4.localTtft.observe", error);
      } catch {
        /* 诊断回调也不能阻断实际内容。 */
      }
    }
    ingestNormalizedEvent(gateway, sessionId, normalizedEvent);
  }
  const sequence = gateway.rawSequenceStates.get(sessionId);
  if (!wasSeen && sequence?.pendingByRawSeq.size) {
    const waiting = sequence.pendingByRawSeq.has(event.sequenceNumber);
    if (!waiting && sequence.sourceEventSeq === previousCursor) return;
    const activeTurn = gateway.publishers.get(sessionId)?.getActiveRuntimeTurnId();
    const ownToolStarted =
      waiting &&
      event.type === SessionEventType.ToolCallStarted &&
      (event.payload as { source?: string }).source !== "subagent" &&
      (!activeTurn || !event.turnId || activeTurn === event.turnId) &&
      sequence.gapToolReadCursor !== sequence.sourceEventSeq;
    // 同一缺口只借第一次真实工具开始补读，避免并行工具和进度流放大读取。
    if (ownToolStarted) sequence.gapToolReadCursor = sequence.sourceEventSeq;
    const boundary =
      ownToolStarted ||
      isExecutionModelComplete(event) ||
      event.type === SessionEventType.TurnComplete ||
      event.type === SessionEventType.TurnError;
    scheduleRawGapRecovery(gateway, sessionId, boundary);
  }
}

export function scheduleRawGapRecovery(
  gateway: IngestGateway,
  sessionId: string,
  retry: boolean,
): void {
  const sequence = gateway.rawSequenceStates.get(sessionId);
  if (sequence?.gapRead) {
    if (retry) sequence.gapRetry = true;
    return;
  }
  void recoverRawGap(gateway, sessionId, retry).catch((error: unknown) => {
    if (!gateway.disposed) gateway.host.onError?.("v4.rawGapRecovery", error, { sessionId });
  });
}

export async function recoverRawGap(
  gateway: IngestGateway,
  sessionId: string,
  retry = true,
): Promise<void> {
  const state = gateway.rawSequenceStates.get(sessionId);
  const publisher = gateway.publishers.get(sessionId);
  const load = gateway.host.loadSettledEventRange;
  if (gateway.disposed || !state?.pendingByRawSeq.size || !publisher?.hasSubscribers() || !load)
    return;
  if (state.gapRead) return state.gapRead;
  const after = state.sourceEventSeq;
  if (!retry && state.gapReadCursor === after) return;
  state.gapReadCursor = after;
  const operation = Promise.resolve()
    .then(async () => {
      if (
        gateway.rawSequenceStates.get(sessionId) !== state ||
        !state.pendingByRawSeq.size ||
        state.sourceEventSeq !== after
      )
        return;
      let through = after;
      for (const seq of state.pendingByRawSeq.keys()) through = Math.max(through, seq - 1);
      const settled = await load(sessionId, after, through);
      // 补读结果只属于发起它的水位 owner。仍在提交或不存在的序号继续等待，不能跳过。
      if (
        gateway.disposed ||
        gateway.rawSequenceStates.get(sessionId) !== state ||
        gateway.publishers.get(sessionId) !== publisher
      )
        return;
      for (const { event, discarded } of settled) {
        const seq = event.sequenceNumber;
        if (
          event.sessionId !== sessionId ||
          seq <= state.sourceEventSeq ||
          seq > through ||
          state.pendingByRawSeq.has(seq)
        )
          continue;
        if (discarded) {
          rejectProjectionEventCommit(
            gateway,
            sessionId,
            String(event.id),
            new ProjectionEventCommitWaitError(
              "fault.projectionEventCommit.applyFailed",
              `runtime publication failed for sequence ${seq}`,
            ),
          );
        }
        ingest(gateway, sessionId, event);
      }
    })
    .finally(() => {
      delete state.gapRead;
      const retry = state.gapRetry === true;
      delete state.gapRetry;
      if (
        gateway.rawSequenceStates.get(sessionId) === state &&
        (retry || state.sourceEventSeq !== after)
      )
        scheduleRawGapRecovery(gateway, sessionId, retry);
    });
  state.gapRead = operation;
  return operation;
}

export function emitLiveTelemetryFact(
  gateway: Pick<
    V4GatewayState,
    "cuaPermissionNormalizer" | "host" | "publishers" | "telemetryEventIds" | "telemetryNormalizer"
  >,
  sessionId: string,
  event: SessionEvent,
): void {
  const eventId = String(event.id);
  // 主 session 与 detached child 各自维护事件序列，eventId 不能假设跨
  // session 全局唯一。旧去重只用 eventId，会把 child 的同号事件误判成主会话重放，
  // 导致前台 Subagent 的真实轮次事实被静默丢弃。
  const telemetryEventKey = `${sessionId}\0${eventId}`;
  if (gateway.telemetryEventIds.has(telemetryEventKey)) return;
  gateway.telemetryEventIds.add(telemetryEventKey);
  if (gateway.telemetryEventIds.size > MAX_TELEMETRY_EVENT_IDS) {
    const oldest = gateway.telemetryEventIds.values().next().value;
    if (typeof oldest === "string") gateway.telemetryEventIds.delete(oldest);
  }
  try {
    const config =
      gateway.publishers.get(sessionId)?.getSnapshot().config ??
      gateway.host.getSessionConfigSeed?.(sessionId) ??
      undefined;
    const fact = gateway.telemetryNormalizer.normalize(sessionId, event, {
      memoryEnabled: gateway.host.getSessionMemoryEnabled?.(sessionId),
      modelName: config?.model,
      modelProvider: config?.provider,
    });
    if (fact) {
      gateway.host.emitConversationTelemetryFact?.(fact);
    }
  } catch (error) {
    // 轮次事实绝不能反向阻断 conversation 投影；严格 schema 失败只记录诊断。
    gateway.host.onError?.("v4.telemetry.normalize", error);
  }
  try {
    const observation = gateway.cuaPermissionNormalizer.normalize(sessionId, event);
    if (observation) gateway.host.emitCuaPermissionObservation?.(observation);
  } catch (error) {
    // 权限观察只是 live UI 提示，schema 或投影异常不能阻断 conversation 主链路。
    gateway.host.onError?.("v4.cuaPermissionObservation.normalize", error);
  }
}

function ingestNormalizedEvent(
  gateway: Pick<
    V4GatewayState,
    | "controlReservations"
    | "createLogEpoch"
    | "flushStates"
    | "host"
    | "hydratedSessions"
    | "inbox"
    | "indexPublishers"
    | "localTtft"
    | "now"
    | "pausedConnections"
    | "projectionEventCommitWaiters"
    | "projectionFaultedSessions"
    | "publishers"
    | "rawSequenceStates"
  > &
    Parameters<typeof observeContentRepair>[0],
  sessionId: string,
  event: SessionEvent,
): void {
  const publisher = ensurePublisher(gateway, sessionId);
  const activeTurn = publisher.getActiveRuntimeTurnId();
  const droppedContentBefore = publisher.getDroppedContentStreamEventCount();
  const promotedQueueRemoval =
    event.type === SessionEventType.TurnSteerDiscarded &&
    (event.payload as { reason?: string }).reason === "promoted";
  const removedQueueItems =
    event.type === SessionEventType.TurnSteerDrained ||
    event.type === SessionEventType.TurnSteerDiscarded
      ? ((event.payload as { pendingInputIds?: string[] }).pendingInputIds ?? []).flatMap(
          (queueItemId) => {
            const item = publisher
              .getSnapshot()
              .queue.items.find((candidate) => candidate.queueItemId === queueItemId);
            return item ? [item] : [];
          },
        )
      : [];
  try {
    publisher.ingest(event);
  } catch (error) {
    const commitError =
      error instanceof ProjectionEventCommitWaitError
        ? error
        : new ProjectionEventCommitWaitError(
            "fault.projectionEventCommit.applyFailed",
            `projection failed to apply event ${String(event.id)}`,
            { cause: error },
          );
    rejectProjectionEventCommit(gateway, sessionId, String(event.id), commitError);
    if (!(error instanceof ProjectionPayloadTooLargeError)) throw error;
    gateway.host.onError?.("v4.projection.payloadTooLarge", error);
    if (!gateway.projectionFaultedSessions.has(sessionId)) {
      gateway.projectionFaultedSessions.add(sessionId);
      void Promise.resolve(
        gateway.host.terminateTurnForProjectionFault?.(sessionId, error.reasonCode),
      ).catch((terminateError) => {
        gateway.host.onError?.("v4.projection.terminate", terminateError);
      });
    }
    return;
  }
  resolveProjectionEventCommit(gateway, sessionId, String(event.id));
  recordDetachedTurnLifecycle(gateway, sessionId, publisher, event);
  if (
    event.type === SessionEventType.TargetChanged &&
    (event.payload as TargetChangedPayload).target?.status === "complete"
  ) {
    try {
      gateway.host.onTargetCompleted?.(sessionId, event);
    } catch (error) {
      gateway.host.onError?.("v4.projection.targetCompleted", error);
    }
  }
  if (
    (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) &&
    (!activeTurn || !event.turnId || event.turnId === activeTurn)
  ) {
    gateway.projectionFaultedSessions.delete(sessionId);
  }
  if (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) {
    const settledInputId = (event.payload as { inputId?: string }).inputId;
    if (settledInputId) {
      // 原因：已从 queue 提拔但尚未发出 SessionInputPromoted 即在准备期失败/取消的输入，
      // 此前未解除 inbox live pin 且未失效持久命令缓存；终态事件到达时统一收口。
      gateway.host.invalidatePersistentCommandFacts?.(sessionId);
      gateway.inbox.releaseLiveInput({ sessionId, commandId: settledInputId });
    }
  }
  // 检出失败会先产生 TurnError，再将原 reservation 退回 queued；恢复原命令的去重保护。
  if (
    event.type === SessionEventType.TurnSteerQueued ||
    (event.type === SessionEventType.TurnSteerDispatchChanged &&
      (event.payload as { state: string }).state === "queued")
  ) {
    const queueItemId = (event.payload as { pendingInputId?: string }).pendingInputId;
    const item = queueItemId
      ? publisher
          .getSnapshot()
          .queue.items.find((candidate) => candidate.queueItemId === queueItemId)
      : undefined;
    if (item) gateway.inbox.pinLiveInput(sessionId, item);
  }
  if (!promotedQueueRemoval) {
    if (removedQueueItems.length > 0) {
      // delete/clear 已先把 durable session_input 写成 cancelled，但本 session
      // 的 persistent command index 可能缓存过旧空结果。必须先失效再解除 live pin，
      // 否则 LRU 淘汰后同 commandId 查询仍可能 unknown 并被重复执行。
      gateway.host.invalidatePersistentCommandFacts?.(sessionId);
    }
    for (const item of removedQueueItems) {
      gateway.inbox.releaseLiveInput({
        sessionId,
        commandId: item.sourceCommandId,
      });
    }
  }
  if (event.type === SessionEventType.SessionInputPromoted) {
    const sourceCommandId = (event.payload as { sourceCommandId?: string }).sourceCommandId;
    if (sourceCommandId) {
      // persistent index 可能早于本条 user message 被 query 过；先失效再解 pin，
      // 后续 LRU 淘汰回源时才能重读刚提交的 transcript，而不是命中旧空 seed。
      gateway.host.invalidatePersistentCommandFacts?.(sessionId);
      gateway.inbox.releaseLiveInput({ sessionId, commandId: sourceCommandId });
    }
  }
  // 丢掉的增量无法通过原投影的 resync 还原，需要回到历史读取源。
  const droppedContent = publisher.getDroppedContentStreamEventCount();
  if (droppedContent > 0 && gateway.hydratedSessions.delete(sessionId)) {
    gateway.host.onError?.(
      "v4.assistantConservation",
      new Error(
        `projection dropped content stream events for session ${sessionId}; scheduling re-hydration`,
      ),
      {
        traceId: event.traceId,
        sessionId,
        turnId: event.turnId,
        sequenceNumber: event.sequenceNumber,
        phase: publisher.getSnapshot().control.phase,
        droppedContent,
      },
    );
  }
  observeContentRepair(gateway, sessionId, event, publisher, droppedContent > droppedContentBefore);
  for (const [routeKey, state] of gateway.flushStates) {
    if (state.sessionId !== sessionId) continue;
    scheduleFlush(gateway, routeKey, state, publisher);
  }
  // sessions-index fan-out（防御式：任何异常都不能打断 conversation 主路径）。
  fanOutToIndex(gateway, sessionId, event);
}
