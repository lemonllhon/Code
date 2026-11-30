import { SessionEventType, type MessageWithParts, type SessionEvent } from "@lcode/contracts";
import type { LCodeWorkspaceRef } from "@lcode/shared";
import type { ConversationRehydrateOptions } from "./conversation-topic-hydration.js";
import {
  ConversationTopicPublisher,
  ProjectionPayloadTooLargeError,
} from "./conversation-topic-publisher.js";
import { type PersistedEventsLoadResult } from "./v4-gateway-contract.js";
import {
  type HydrationBuffer,
  type RawSequenceState,
  type V4GatewayState,
} from "./v4-gateway-state.js";
import { ProjectionEventCommitWaitError } from "./v4-gateway-errors.js";
import {
  ensurePublisher,
  hasLiveConversation,
  recordDetachedTurnLifecycle,
  seedPublisherConfig,
  seedPublisherUsage,
} from "./v4-gateway-publishers.js";

import { publishCurrentSummaryToIndex } from "./v4-gateway-sessions-index.js";
import {
  collectRuntimeEventsAfterHydration,
  normalizeRuntimeEventSequence,
  resolveProjectionEventCommit,
  rejectProjectionEventCommit,
  rejectProjectionEventWaiters,
} from "./v4-gateway-sequence.js";
import { flushRehydratedConversation } from "./v4-gateway-delivery.js";
import { HYDRATION_TRACE_ID } from "./projection-state.js";

type HydrationGateway = Pick<
  V4GatewayState,
  | "controlReservations"
  | "createLogEpoch"
  | "contentRepairs"
  | "detachedLiveSessions"
  | "detachedTerminalAt"
  | "disposed"
  | "flushStates"
  | "host"
  | "hydratedSessions"
  | "hydrationBuffers"
  | "hydrationInFlight"
  | "indexPublishers"
  | "localTtft"
  | "now"
  | "onRawSequenceRebuilt"
  | "pausedConnections"
  | "projectionEventCommitWaiters"
  | "publishers"
  | "rawSequenceStates"
>;

/**
 * 冷恢复 READY 只在明确需要 activation 的入口创建；hydratePublisher 保持 projection-only。
 * 注册 promise 早于 activation，避免 record 提前入册后并发 command/query 越过恢复水位。
 */
export function ensureColdReadyPublisher(
  gateway: HydrationGateway &
    Pick<V4GatewayState, "coldResume" | "detachedTerminalAt" | "readyFlights">,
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
    if (outcome.status === "resumed") gateway.detachedTerminalAt.delete(sessionId);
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

export type ConversationProjectionReadState = Parameters<typeof hydratePublisher>[0] &
  Pick<V4GatewayState, "detachedLiveSessions" | "detachedTerminalAt" | "readyFlights">;

/** 只读查询可等待现有 READY；冷查询自己只物化历史投影。 */
export async function hydratePublisherForRead(
  gateway: ConversationProjectionReadState,
  sessionId: string,
): Promise<ConversationTopicPublisher> {
  const ready = gateway.readyFlights.get(sessionId);
  if (ready) return ready;
  if (!hasLiveConversation(gateway, sessionId) && !gateway.host.loadPersistedEvents)
    throw new Error(`fault.history.sessionNotFound: ${sessionId}`);
  const publisher = await hydratePublisher(gateway, sessionId);
  if (!hasLiveConversation(gateway, sessionId))
    gateway.detachedTerminalAt.set(sessionId, gateway.now());
  return publisher;
}

/** 所有投影读回共用会话单飞与 raw 事件缓冲。 */
export function hydratePublisher(
  gateway: HydrationGateway,
  sessionId: string,
  persistedMessages?: MessageWithParts[],
  forceRebuild = false,
  workspace?: LCodeWorkspaceRef,
  recovery?: ConversationRehydrateOptions["recovery"],
): Promise<ConversationTopicPublisher> {
  const existing = gateway.publishers.get(sessionId);
  // 已 hydrate 过的 live publisher：直接复用（避免重复重建 / 双计）。
  if (
    existing &&
    gateway.hydratedSessions.has(sessionId) &&
    !forceRebuild &&
    existing.getDroppedContentStreamEventCount() === 0
  )
    return Promise.resolve(existing);

  const inFlight = gateway.hydrationInFlight.get(sessionId);
  if (inFlight) return inFlight;
  const buffer: HydrationBuffer = {
    cancelled: false,
    eventIds: new Set<string>(),
    rawEvents: [],
  };
  gateway.hydrationBuffers.set(sessionId, buffer);
  const hydration = performHydration(
    gateway,
    sessionId,
    buffer,
    persistedMessages,
    forceRebuild,
    workspace,
    recovery,
  ).finally(() => {
    if (gateway.hydrationBuffers.get(sessionId) === buffer)
      gateway.hydrationBuffers.delete(sessionId);
    if (gateway.hydrationInFlight.get(sessionId) === hydration)
      gateway.hydrationInFlight.delete(sessionId);
  });
  gateway.hydrationInFlight.set(sessionId, hydration);
  return hydration;
}

export async function performHydration(
  gateway: HydrationGateway,
  sessionId: string,
  buffer: HydrationBuffer,
  persistedMessages?: MessageWithParts[],
  forceRebuild = false,
  workspace?: LCodeWorkspaceRef,
  recovery?: ConversationRehydrateOptions["recovery"],
): Promise<ConversationTopicPublisher> {
  const existingAtStart = gateway.publishers.get(sessionId);
  const repairAtStart = gateway.contentRepairs.get(sessionId);
  const repairingTerminalAtStart = repairAtStart?.terminal;
  const liveSessionAtStart = gateway.host.sessionExists(sessionId);
  const hydrationStartedAt = performance.now();
  gateway.host.onDebug?.(
    `v4 hydrate started session=${sessionId} liveSessionAtStart=${String(liveSessionAtStart)} ` +
      `existingPublisherAtStart=${String(existingAtStart !== undefined)} ` +
      `persistedMessages=${String(persistedMessages?.length ?? 0)}`,
  );
  const loaded: PersistedEventsLoadResult = gateway.host.loadPersistedEvents
    ? await gateway.host
        .loadPersistedEvents(sessionId, persistedMessages, workspace)
        .catch((error) => {
          gateway.host.onError?.("v4.hydrate", error, {
            durationMs: Math.max(0, Math.round(performance.now() - hydrationStartedAt)),
            existingPublisherAtStart: existingAtStart !== undefined,
            liveSessionAtStart,
            phase: "loadPersistedEvents",
            persistedMessages: persistedMessages?.length ?? 0,
            sessionId,
          });
          // 持久读取失败不能伪装空历史，交由同一 READY owner 暴露恢复错误。
          throw error;
        })
    : { events: [] as SessionEvent[], synthesized: false, sourceEventSeq: 0 };

  const cliHydrateLoadMs = Math.max(0, Math.round(performance.now() - hydrationStartedAt));
  gateway.host.onDebug?.(
    `v4 hydrate loaded session=${sessionId} events=${loaded.events.length} ` +
      `synthesized=${String(loaded.synthesized)} sourceEventSeq=${String(loaded.sourceEventSeq ?? 0)} ` +
      `durationMs=${String(cliHydrateLoadMs)}`,
  );

  if (gateway.disposed || buffer.cancelled)
    throw new Error(`v4 hydration cancelled for session ${sessionId}`);

  const latestPublisher = gateway.publishers.get(sessionId);
  const repairingContent =
    latestPublisher !== undefined && latestPublisher.getDroppedContentStreamEventCount() > 0;
  const previousSequenceState = gateway.rawSequenceStates.get(sessionId);
  // 普通补读必须尊重原命令裁决。显式强制重建仍用于已经提交的权限恢复。
  const events =
    !forceRebuild && previousSequenceState?.failedEventById.size
      ? loaded.events.filter(
          (event) => !previousSequenceState.failedEventById.has(String(event.id)),
        )
      : loaded.events;
  const sourceEventSeq = Math.max(
    0,
    loaded.sourceEventSeq ??
      (loaded.synthesized
        ? 0
        : loaded.events.reduce((maximum, event) => Math.max(maximum, event.sequenceNumber), 0)),
  );
  const repair = gateway.contentRepairs.get(sessionId);
  const liveRepair = repairingTerminalAtStart && repair === repairAtStart ? undefined : repair;
  const activeTurnId = latestPublisher?.getActiveRuntimeTurnId();
  const requiredTurnId = activeTurnId ?? liveRepair?.turnId;
  const firstDroppedRawEvent = liveRepair
    ? gateway.rawSequenceStates
        .get(sessionId)
        ?.recentRawEventsById.get(liveRepair.firstDroppedEventId)
    : undefined;
  // 持久输入可能先于可重放的活动轮。合成历史会给孤立的输入补终态，
  // 此时不能覆盖已消费的 live TurnStarted，也不能把不完整的读回当成修复成功。
  if (
    !forceRebuild &&
    latestPublisher &&
    requiredTurnId &&
    (!events.some(
      (event) => event.type === SessionEventType.TurnStarted && event.turnId === requiredTurnId,
    ) ||
      (liveRepair &&
        !(
          firstDroppedRawEvent &&
          (firstDroppedRawEvent.sequenceNumber <= 0 ||
            firstDroppedRawEvent.sequenceNumber > sourceEventSeq)
        ) &&
        !events.some((event) => String(event.id) === liveRepair.firstDroppedEventId)))
  ) {
    gateway.host.onDebug?.(
      `v4 hydrate deferred for active turn session=${sessionId} turn=${requiredTurnId} sourceEventSeq=${sourceEventSeq}`,
    );
    return latestPublisher;
  }
  // 事件日志完整（synthesized=false）且已有健康 live publisher（流式）→ 保留，不重放。
  if (
    existingAtStart &&
    latestPublisher === existingAtStart &&
    !loaded.synthesized &&
    !forceRebuild &&
    !repairingContent
  ) {
    // 创建时种子可能落空（record 尚未入册），首次订阅补一次（幂等、事件优先）。
    gateway.hydrationBuffers.delete(sessionId);
    seedPublisherConfig(gateway, sessionId, latestPublisher);
    if (loaded.configSeed) latestPublisher.seedConfig(loaded.configSeed);
    if (loaded.sharedContextImport)
      latestPublisher.seedSharedContextImport(loaded.sharedContextImport);
    await seedPublisherUsage(
      gateway,
      sessionId,
      latestPublisher,
      persistedMessages,
      loaded.usageSeed,
    );
    if (gateway.disposed || gateway.publishers.get(sessionId) !== latestPublisher)
      throw new Error(`v4 hydration cancelled for session ${sessionId}`);
    if (latestPublisher.getDroppedContentStreamEventCount() === 0)
      gateway.hydratedSessions.add(sessionId);
    publishCurrentSummaryToIndex(gateway, sessionId);
    return latestPublisher;
  }

  // load 等待期间 publisher 仍在推进。用最新实例并补回读取水位以后的事件。
  const publisher = latestPublisher ?? existingAtStart ?? ensurePublisher(gateway, sessionId);
  if (!repairingContent || forceRebuild) {
    rejectProjectionEventWaiters(
      gateway,
      sessionId,
      new ProjectionEventCommitWaitError(
        "fault.projectionEventCommit.rehydrated",
        `conversation projection rehydrated while waiting for event commit: ${sessionId}`,
      ),
    );
  }
  const failedDuringReplay = new Map<string, ProjectionEventCommitWaitError>();
  publisher.rehydrate(events, {
    // 修复会替换已丢内容的历史，即使新旧 seq 相同，旧 base 也不能续传。
    ...(repairingContent ? { logEpoch: gateway.createLogEpoch(sessionId) } : {}),
    deferredFileChangeHydrator: loaded.deferredFileChangeHydrator ?? null,
    hydrationTiming: { cliHydrateLoadMs, ...loaded.loadTiming },
    preserveReservation: (reservation) => gateway.controlReservations.has(reservation),
    ...(recovery ? { recovery } : {}),
    // 恢复时 transcript/event store 可能仍含运行期已拒绝的超大正文。不能让同一事实
    // 在 CLI 重启后再次把 subscribe 卡死；跳过该不可传输 projection event，继续归约
    // 后续持久 TurnError/TurnComplete，使冷快照停在最后一个可恢复边界。
    onPayloadTooLarge: (error, event) => {
      failedDuringReplay.set(
        String(event.id),
        new ProjectionEventCommitWaitError(
          "fault.projectionEventCommit.applyFailed",
          `projection rejected hydrated payload: ${String(event.id)}`,
          { cause: error },
        ),
      );
      gateway.host.onError?.("v4.hydrate.payloadTooLarge", error, {
        phase: "publisher.rehydrate",
        sessionId,
      });
    },
  });
  if (gateway.detachedLiveSessions.has(sessionId)) {
    const lastBoundary = events.findLast(
      (event) =>
        event.type === SessionEventType.TurnStarted ||
        event.type === SessionEventType.TurnComplete ||
        event.type === SessionEventType.TurnError,
    );
    if (
      lastBoundary &&
      lastBoundary.traceId !== HYDRATION_TRACE_ID &&
      !failedDuringReplay.has(String(lastBoundary.id))
    )
      recordDetachedTurnLifecycle(gateway, sessionId, publisher, lastBoundary);
  }
  if (loaded.sharedContextImport) publisher.seedSharedContextImport(loaded.sharedContextImport);
  if (loaded.subagentsSeed) publisher.seedSubagents(loaded.subagentsSeed);
  // 同次恢复的种子先应用，再补 live buffer；较新的使用量和选模事件始终获胜。
  if (loaded.usageSeed) publisher.seedUsage(loaded.usageSeed);
  if (loaded.configSeed) publisher.seedConfig(loaded.configSeed);
  const sequenceState: RawSequenceState = {
    sourceEventSeq,
    offset: publisher.getSnapshot().seq - sourceEventSeq,
    lastTransportSeq: publisher.getSnapshot().seq,
    seenEventIds: new Set(events.map((event) => String(event.id))),
    appliedEventIds: new Set(events.map((event) => String(event.id))),
    failedEventById: new Map(previousSequenceState?.failedEventById),
    pendingByRawSeq: new Map(),
    recentRawEventsById: new Map(),
  };
  gateway.rawSequenceStates.set(sessionId, sequenceState);
  for (const [eventId, error] of failedDuringReplay) {
    sequenceState.appliedEventIds.delete(eventId);
    rejectProjectionEventCommit(gateway, sessionId, eventId, error);
  }
  // 活补读不取消并发命令的等待者。只确认本次确实归约成功的事实。
  for (const eventId of gateway.projectionEventCommitWaiters.get(sessionId)?.keys() ?? []) {
    if (sequenceState.appliedEventIds.has(eventId))
      resolveProjectionEventCommit(gateway, sessionId, eventId);
  }
  const replayEvents = collectRuntimeEventsAfterHydration(
    previousSequenceState,
    buffer.rawEvents,
    sourceEventSeq,
  );
  for (const rawEvent of replayEvents) {
    for (const normalized of normalizeRuntimeEventSequence(gateway, sessionId, rawEvent)) {
      try {
        publisher.ingest(normalized);
        recordDetachedTurnLifecycle(gateway, sessionId, publisher, normalized);
        resolveProjectionEventCommit(gateway, sessionId, String(normalized.id));
      } catch (error) {
        rejectProjectionEventCommit(
          gateway,
          sessionId,
          String(normalized.id),
          new ProjectionEventCommitWaitError(
            "fault.projectionEventCommit.applyFailed",
            `projection failed to apply hydrated event ${String(normalized.id)}`,
            { cause: error },
          ),
        );
        if (!(error instanceof ProjectionPayloadTooLargeError)) throw error;
        gateway.host.onError?.("v4.hydrate.payloadTooLarge", error, {
          phase: "replayBufferedEvents",
          sessionId,
        });
      }
    }
  }
  // publisher 已替换且 buffer 已同步补齐；在 usage seed 的异步等待窗口内，新 raw
  // event 直接走上面的 per-session sequence state 进入新 publisher，不再需要二次 replay。
  if (gateway.hydrationBuffers.get(sessionId) === buffer)
    gateway.hydrationBuffers.delete(sessionId);
  // 冷恢复种子（重放之后）：resume 已把历史会话的上次选型写回 runtime
  // （reconcileResumedRuntimeSettings），而合成/持久化事件里可能没有 ModelSelected——
  // 种子只填事件未触碰的字段，日志有值时以日志为准（冷恢复口径）。
  seedPublisherConfig(gateway, sessionId, publisher);
  if (loaded.usageSeed === undefined)
    await seedPublisherUsage(gateway, sessionId, publisher, persistedMessages);
  if (gateway.disposed || buffer.cancelled || gateway.publishers.get(sessionId) !== publisher)
    throw new Error(`v4 hydration cancelled for session ${sessionId}`);
  if (publisher.getDroppedContentStreamEventCount() === 0) {
    gateway.hydratedSessions.add(sessionId);
    if (repair && gateway.contentRepairs.get(sessionId) === repair)
      gateway.contentRepairs.delete(sessionId);
  } else {
    gateway.hydratedSessions.delete(sessionId);
  }
  flushRehydratedConversation(gateway, sessionId, publisher, repairingContent);
  if (sequenceState.pendingByRawSeq.size) gateway.onRawSequenceRebuilt(sessionId);
  publishCurrentSummaryToIndex(gateway, sessionId);
  return publisher;
}
