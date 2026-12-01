import type {
  ConversationDelta,
  ConversationSnapshot,
  ConversationTopicFrame,
  DeliveryProfile,
  DeliveryProfileName,
  SubscribeAck,
} from "@lcode/shared/lcode-protocol-v4";
import { PROTOCOL_V4_LIMITS } from "@lcode/shared/lcode-protocol-v4";
import type { DeferredFileChangeHydrator } from "./deferred-file-change-summaries.js";
import type { DeferredOlderHistoryController } from "./deferred-older-history.js";
import { ProductProjection } from "./product-projection.js";
import type { TurnModelBaseline } from "./product-projection-state.js";
import type { TopicFrameReservation } from "./topic-frame-reservation.js";
import { getWireSnapshot, measureWireSnapshotBytes } from "./conversation-topic-queries.js";
import { nonNegativeHardBound } from "./conversation-topic-buffer.js";

export interface LogEntry {
  seq: number;
  deltas: ConversationDelta[];
  bytes: number;
}

export interface Subscription {
  subscriptionId: string;
  connectionId: string;
  profile: DeliveryProfile;
  /** flush buffer：push 时已过 profile 过滤，flush 时 coalesce 打帧。 */
  buffer: ConversationDelta[];
  bufferBytes: number;
  /** buffer 超限后只保留恢复意图，不继续为慢订阅者积压 delta。 */
  resyncRequired: boolean;
  /** 帧区间记账水位：下一帧 fromSeq（(fromSeq, toSeq] 语义）。 */
  sentSeq: number;
  /** 编码/写入期间保留的稳定 logical frame。 */
  inFlight: TopicFrameReservation<ConversationTopicFrame> | null;
  nextLogicalFrameOrdinal: number;
}

export interface ConversationSubscribeParams {
  connectionId: string;
  base?: { logEpoch: string; seq: number };
  /** 缺省 replayable（ws 默认；MessagePort 宿主显式传 continuous）。 */
  deliveryProfile?: DeliveryProfileName;
}

export interface ConversationSubscribeResult {
  ack: SubscribeAck;
  reservation: TopicFrameReservation<ConversationTopicFrame> | null;
  /** initial encode 失败且 ACK 未 admission 时，原子恢复被替换的旧 subscription。 */
  rollback(): boolean;
  /** snapshot 帧或 resume 的续传帧；水位已对齐时仍提供空 initial delta 帧。 */
  readonly frame: ConversationTopicFrame | null;
}

export interface ConversationResyncRequest {
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
}

export interface ConversationTopicPublisherOptions {
  workflowOwnerUnavailable?: ConversationSnapshot["workflowOwnerUnavailable"];
  worktreeRecoveryRequired?: ConversationSnapshot["worktreeRecoveryRequired"];
  initialRowIdOffset?: number;
  initialLastTurnModel?: TurnModelBaseline;
  /** CLI 时钟（frame.sentAt / clockOffset 估计源）。 */
  now?: () => number;
  /** 事件保留窗（条），默认 PROTOCOL_V4_LIMITS.eventRetentionPerSession。 */
  retention?: number;
  /** 回放窗口的 UTF-8 delta 字节预算；在线发送独立结算。 */
  retentionMaxBytes?: number;
  /** 每订阅者 coalesce 后 op 上限；主要用于协议配置与边界测试。 */
  subscriberBufferMaxOps?: number;
  /** 每订阅者 logical deltas payload 的 UTF-8 byte 上限。 */
  subscriberBufferMaxBytes?: number;
}

export interface ConversationSubscriberBufferLimits {
  maxOps?: number;
  maxBytes?: number;
}

export type ConversationSubscriberBufferResult =
  | {
      kind: "buffered";
      deltas: ConversationDelta[];
      encodedBytes: number;
    }
  | { kind: "overflow" };

export interface ConversationHydrationTiming {
  cliResumeMs?: number;
  cliHydrateLoadMs?: number;
  cliFileChangesMs?: number;
  cliRehydrateMs?: number;
  deferredFileChangeTurns?: number;
}

export interface ConversationTopicState {
  readonly sessionId: string;
  logEpoch: string;
  readonly topic: string;
  projection: ProductProjection;
  readonly now: () => number;
  readonly retention: number;
  readonly retentionMaxBytes: number;
  logBytes: number;
  readonly subscriberBufferMaxOps: number;
  readonly subscriberBufferMaxBytes: number;
  /** 有界日志：seq 升序；resume 只在 (floorSeq, currentSeq] 内合法。 */
  readonly log: LogEntry[];
  /** 保留窗下界：base.seq < floorSeq 的恢复请求已无法无损续传 → 只能 snapshot。 */
  floorSeq: number;
  readonly subscriptions: Map<string, Subscription>;
  readonly subscriptionIdByConnection: Map<string, string>;
  nextSubscriptionSerial: number;
  nextLogicalFrameSerial: number;
  /** 当前 snapshot logical frame 的保守上界；流式追加只累计增量，逼近上限才精确序列化。 */
  wireSnapshotBytesUpperBound: number;
  /** 长会话冷打开阶段延后的历史文件变更按需加载器；rehydrate 换代时原子替换。 */
  deferredFileChangeHydrator: DeferredFileChangeHydrator | null;
  /** 长会话尾窗冷加载尚未物化的更早历史分块控制器；rehydrate 换代时原子替换。 */
  deferredOlderHistory: DeferredOlderHistoryController | null;
  /** 最近一次冷恢复/重物化的子阶段耗时诊断（仅用于冷 subscribe ACK openTiming）。 */
  lastHydrationTiming: ConversationHydrationTiming | null;
}

export function createConversationTopicState(
  sessionId: string,
  logEpoch: string,
  options: ConversationTopicPublisherOptions = {},
): ConversationTopicState {
  const state: ConversationTopicState = {
    sessionId,
    logEpoch,
    topic: `conversation/${sessionId}`,
    projection: new ProductProjection(sessionId, logEpoch, options),
    now: options.now ?? Date.now,
    retention: options.retention ?? PROTOCOL_V4_LIMITS.eventRetentionPerSession,
    retentionMaxBytes: nonNegativeHardBound(
      options.retentionMaxBytes,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes,
      "retentionMaxBytes",
    ),
    logBytes: 0,
    subscriberBufferMaxOps: nonNegativeHardBound(
      options.subscriberBufferMaxOps,
      PROTOCOL_V4_LIMITS.subscriberBufferMaxOps,
      "subscriberBufferMaxOps",
    ),
    subscriberBufferMaxBytes: nonNegativeHardBound(
      options.subscriberBufferMaxBytes,
      PROTOCOL_V4_LIMITS.subscriberBufferMaxBytes,
      "subscriberBufferMaxBytes",
    ),
    log: [],
    floorSeq: 0,
    subscriptions: new Map(),
    subscriptionIdByConnection: new Map(),
    nextSubscriptionSerial: 1,
    nextLogicalFrameSerial: 1,
    wireSnapshotBytesUpperBound: 0,
    deferredFileChangeHydrator: null,
    deferredOlderHistory: null,
    lastHydrationTiming: null,
  };
  state.wireSnapshotBytesUpperBound = measureWireSnapshotBytes(state, getWireSnapshot(state));
  return state;
}
