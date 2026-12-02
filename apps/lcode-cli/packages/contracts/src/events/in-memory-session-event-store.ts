import type {
  SessionEventStorePort,
  SessionEventStoreStats,
  SettledSessionEvent,
} from "../interfaces/session.port.js";
import type { SessionId } from "../interfaces/shared.js";
import type { SessionEvent } from "./session.events.js";
import {
  createSessionEventRetentionPolicy,
  isTransientSessionEvent,
  SEALED_TURN_TRANSIENT_GRACE_MS,
  type SessionEventRetentionMode,
  type SessionEventRetentionPolicy,
} from "./session-event-retention.js";

export interface InMemorySessionEventStoreOptions {
  /** 默认 `turn-window`；`unbounded` 供回滚与对照测试。也可注入自定义策略工厂（按 session 创建）。 */
  retention?: SessionEventRetentionMode | (() => SessionEventRetentionPolicy);
  /** 供测试覆盖单 session 瞬态事件上限；默认沿用 policy.maxRetainedTransient。 */
  maxRetainedTransient?: number | null;
  /** 供测试注入的时钟；生产用 Date.now。 */
  now?: () => number;
}

interface SessionEventState {
  events: SessionEvent[];
  latestSequenceNumber: number;
  policy: SessionEventRetentionPolicy;
  evictedEvents: number;
  retainedTransientCount: number;
  pendingPublication: Map<SessionEvent["id"], number>;
  discarded: Set<SessionEvent["id"]>;
}

/**
 * 进程内 session event store。
 *
 * 它是 live / replay / snapshot 序号的唯一来源，因此所有事件都经 `append` 分配 seq；
 * 但瞬态事件只按 turn 窗口驻留，已完成并被下一 turn 取代的桶会从内存淘汰。
 * append 若每次全量拷贝数组且永不淘汰，长会话内存就会按 token 线性增长。
 */
export class InMemorySessionEventStore implements SessionEventStorePort {
  private readonly sessions = new Map<SessionId, SessionEventState>();
  private readonly createPolicy: () => SessionEventRetentionPolicy;
  private readonly maxRetainedTransientOverride?: number | null;
  private readonly now: () => number;

  constructor(options: InMemorySessionEventStoreOptions = {}) {
    const retention = options.retention ?? "turn-window";
    this.createPolicy =
      typeof retention === "function"
        ? retention
        : () => createSessionEventRetentionPolicy(retention);
    this.maxRetainedTransientOverride = options.maxRetainedTransient;
    this.now = options.now ?? (() => Date.now());
  }

  private resolveTransientCap(state: SessionEventState): number | null {
    const configured =
      this.maxRetainedTransientOverride !== undefined
        ? this.maxRetainedTransientOverride
        : (state.policy.maxRetainedTransient ?? null);
    return configured !== null && configured > 0 ? configured : null;
  }

  private stateFor(sessionId: SessionId): SessionEventState {
    let state = this.sessions.get(sessionId);
    if (!state) {
      state = {
        events: [],
        latestSequenceNumber: 0,
        policy: this.createPolicy(),
        evictedEvents: 0,
        retainedTransientCount: 0,
        pendingPublication: new Map(),
        discarded: new Set(),
      };
      this.sessions.set(sessionId, state);
    }
    return state;
  }

  async append(
    event: SessionEvent,
    options?: { pendingPublication?: boolean },
  ): Promise<SessionEvent> {
    const state = this.stateFor(event.sessionId);
    const sequenceNumber =
      event.sequenceNumber > 0 ? event.sequenceNumber : state.latestSequenceNumber + 1;
    // 计数器只增不减：淘汰不能让后续 getLatestSequenceNumber()+1 生成重复 seq。
    state.latestSequenceNumber = Math.max(state.latestSequenceNumber, sequenceNumber);
    const storedEvent = { ...event, sequenceNumber };
    if (options?.pendingPublication) state.pendingPublication.set(event.id, sequenceNumber);
    state.events.push(storedEvent);
    if (isTransientSessionEvent(storedEvent)) state.retainedTransientCount += 1;
    const evictTurnIds = state.policy.onAppend(storedEvent, this.now());
    if (evictTurnIds.length > 0) {
      this.evictTransientEvents(state, new Set(evictTurnIds));
    }
    this.trimExcessTransientEvents(state);
    return storedEvent;
  }

  /**
   * 批量写入已排序历史事件（例如冷恢复千级 workspace checkpoint）：
   * 单次同步循环完成序号分配与驻留策略更新，避免上千次 await 微任务调度，
   * 并在批次末合并一次瞬态淘汰扫描。
   */
  async appendBatch(events: readonly SessionEvent[]): Promise<SessionEvent[]> {
    if (events.length === 0) return [];
    const stored: SessionEvent[] = [];
    const nowMs = this.now();
    const pendingEvictions = new Map<SessionEventState, Set<string>>();
    const touchedStates = new Set<SessionEventState>();
    for (const event of events) {
      const state = this.stateFor(event.sessionId);
      touchedStates.add(state);
      const sequenceNumber =
        event.sequenceNumber > 0 ? event.sequenceNumber : state.latestSequenceNumber + 1;
      state.latestSequenceNumber = Math.max(state.latestSequenceNumber, sequenceNumber);
      const storedEvent = { ...event, sequenceNumber };
      state.events.push(storedEvent);
      if (isTransientSessionEvent(storedEvent)) state.retainedTransientCount += 1;
      const evictTurnIds = state.policy.onAppend(storedEvent, nowMs);
      if (evictTurnIds.length > 0) {
        let bucket = pendingEvictions.get(state);
        if (!bucket) {
          bucket = new Set<string>();
          pendingEvictions.set(state, bucket);
        }
        for (const turnId of evictTurnIds) bucket.add(turnId);
      }
      stored.push(storedEvent);
    }
    for (const [state, turnIds] of pendingEvictions) {
      this.evictTransientEvents(state, turnIds);
    }
    for (const state of touchedStates) {
      this.trimExcessTransientEvents(state);
    }
    return stored;
  }

  settlePublication(event: SessionEvent, published: boolean): void {
    const state = this.sessions.get(event.sessionId);
    if (!state || !state.pendingPublication.delete(event.id)) return;
    if (!published) state.discarded.add(event.id);
    this.trimExcessTransientEvents(state);
  }

  getReplayableSequenceNumber(sessionId: SessionId): number {
    const state = this.sessions.get(sessionId);
    if (!state) return 0;
    let through = state.latestSequenceNumber;
    for (const pending of state.pendingPublication.values())
      through = Math.min(through, pending - 1);
    return through;
  }

  async readSettledEventRange(
    sessionId: SessionId,
    after: number,
    through: number,
  ): Promise<SettledSessionEvent[]> {
    const events =
      after > 0 ? await this.getEventsAfter(sessionId, after) : await this.getEvents(sessionId);
    const state = this.sessions.get(sessionId);
    if (!state) return [];
    return events.flatMap((event) =>
      event.sequenceNumber > after &&
      event.sequenceNumber <= through &&
      !state.pendingPublication.has(event.id)
        ? [{ event, discarded: state.discarded.has(event.id) }]
        : [],
    );
  }

  /**
   * 时间兜底（由 60s 低频 tick 调用）：淘汰结束超过 grace 且没有后继 turn 的 sealed turn 的瞬态事件。
   * 覆盖 subagent 子 session 这类一次性 session。返回本次淘汰条数。
   */
  pruneTransientEvents(
    nowMs: number = this.now(),
    graceMs: number = SEALED_TURN_TRANSIENT_GRACE_MS,
  ): number {
    let evicted = 0;
    for (const state of this.sessions.values()) {
      const expired = state.policy.collectExpired(nowMs, graceMs);
      if (expired.length === 0) {
        continue;
      }
      const before = state.evictedEvents;
      this.evictTransientEvents(state, new Set(expired));
      evicted += state.evictedEvents - before;
    }
    return evicted;
  }

  private evictTransientEvents(state: SessionEventState, turnIds: ReadonlySet<string>): void {
    const retained: SessionEvent[] = [];
    for (const event of state.events) {
      if (
        isTransientSessionEvent(event) &&
        event.turnId &&
        turnIds.has(event.turnId) &&
        !state.pendingPublication.has(event.id)
      ) {
        state.evictedEvents += 1;
        state.retainedTransientCount = Math.max(0, state.retainedTransientCount - 1);
        state.discarded.delete(event.id);
        continue;
      }
      retained.push(event);
    }
    state.events = retained;
  }

  /**
   * 活跃长单轮瞬态事件滑窗裁剪：超出上限时按最旧顺序裁剪已发布瞬态事件至 75% 目标水位
   *（均摊 O(1)），绝不裁剪在途 pendingPublication 或持久化事件。
   */
  private trimExcessTransientEvents(state: SessionEventState): void {
    const cap = this.resolveTransientCap(state);
    if (cap === null || state.retainedTransientCount <= cap) return;
    const targetRetained = Math.max(1, Math.floor(cap * 0.75));
    let toDrop = state.retainedTransientCount - targetRetained;
    const retained: SessionEvent[] = [];
    for (const event of state.events) {
      if (toDrop > 0 && isTransientSessionEvent(event) && !state.pendingPublication.has(event.id)) {
        state.evictedEvents += 1;
        state.retainedTransientCount = Math.max(0, state.retainedTransientCount - 1);
        state.discarded.delete(event.id);
        toDrop -= 1;
        continue;
      }
      retained.push(event);
    }
    state.events = retained;
  }

  async getEvents(sessionId: SessionId): Promise<SessionEvent[]> {
    return [...(this.sessions.get(sessionId)?.events ?? [])];
  }

  async getEventsAfter(sessionId: SessionId, sequenceNumber: number): Promise<SessionEvent[]> {
    return (this.sessions.get(sessionId)?.events ?? []).filter(
      (event) => event.sequenceNumber > sequenceNumber,
    );
  }

  async getLatestSequenceNumber(sessionId: SessionId): Promise<number> {
    return this.sessions.get(sessionId)?.latestSequenceNumber ?? 0;
  }

  async deleteSession(sessionId: SessionId): Promise<void> {
    this.sessions.delete(sessionId);
  }

  /** 供内存诊断日志读取驻留规模；只数长度，不拷贝。 */
  getStats(): SessionEventStoreStats {
    let events = 0;
    let evictedEvents = 0;
    let retainedTransient = 0;
    for (const state of this.sessions.values()) {
      events += state.events.length;
      evictedEvents += state.evictedEvents;
      retainedTransient += state.retainedTransientCount;
    }
    return { sessions: this.sessions.size, events, evictedEvents, retainedTransient };
  }
}

export function createInMemorySessionEventStore(
  options?: InMemorySessionEventStoreOptions,
): InMemorySessionEventStore {
  return new InMemorySessionEventStore(options);
}
