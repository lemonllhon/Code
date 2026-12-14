export type SessionDeactivationReason = "high_water_lru" | "idle_timeout";

export interface SessionDeactivationDecision {
  highWaterCount: number;
  idleMs: number;
  idleTimeoutMs: number;
  reason: SessionDeactivationReason;
  residentCountBefore: number;
  targetCount: number;
}

export interface SessionResidencyFacts {
  /** 只作同步身份比较，不持久化、不发往客户端。 */
  instance?: object;
  persisted: boolean;
  /** 连接已关闭且当前零订阅的未晋升 deferred 草稿，允许跳过 TTL 立即回收。 */
  abandonedDraft?: boolean;
  hasResidencyBlockingWork: boolean;
  hasPendingInteractions: boolean;
  hasQueuedCommands: boolean;
  hasSubscribers: boolean;
  hasLegacySubscriber: boolean;
  lastActivityAt: number;
}

export interface SessionResidentPoolHost {
  listSessionIds(): string[];
  readResidencyFacts(sessionId: string): SessionResidencyFacts | null;
  /**
   * 首个同步执行片必须把 session 从 resident registry 摘除；返回 Promise 只等待
   * app.close 等异步收尾。
   */
  deactivate(
    sessionId: string,
    expected: SessionResidencyFacts,
  ): { status: "blocked" } | { status: "started"; completion: Promise<void> };
  onBlocked?(sessionId: string, decision: SessionDeactivationDecision): void;
  onDeactivated?(sessionId: string, decision: SessionDeactivationDecision): void;
  onError?(sessionId: string, error: unknown, decision: SessionDeactivationDecision): void;
}

export interface SessionResidentPoolOptions {
  highWaterCount?: number;
  idleTimeoutMs?: number;
  /**
   * 当常驻会话总数未超过 targetCount 时，对已持久化会话应用的更长低水位保活时长。
   * 显式传入 idleTimeoutMs 但未传本项时默认跟随 idleTimeoutMs，保证固定 TTL 单测行为确定。
   */
  lowWaterIdleTimeoutMs?: number;
  now?: () => number;
  targetCount?: number;
  onDeactivationSettled?: () => void;
}
