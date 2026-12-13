import { SessionEventType, type MessageWithParts, type SessionEvent } from "@lcode/contracts";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";
import type { SessionUsageSeed } from "./product-projection.js";
import { type V4GatewayState } from "./v4-gateway-state.js";

export function ensurePublisher(
  gateway: Pick<V4GatewayState, "createLogEpoch" | "host" | "now" | "publishers">,
  sessionId: string,
): ConversationTopicPublisher {
  let publisher = gateway.publishers.get(sessionId);
  if (!publisher) {
    publisher = new ConversationTopicPublisher(sessionId, gateway.createLogEpoch(sessionId), {
      now: gateway.now,
    });
    gateway.publishers.set(sessionId, publisher);
    // config 种子：创建即注入 runtime 真值（不产 delta / 不 bump revision）。
    seedPublisherConfig(gateway, sessionId, publisher);
  }
  return publisher;
}

/**
 * config 种子注入（防御式：种子失败不打断 conversation 主路径）。
 * 幂等且事件优先（seedConfig 跳过事件触碰过的字段），故在 publisher 创建与
 * hydration 收尾两处都调用——创建时机可能早于 record 完全就位（createSessionRecord
 * 事件接线期间），hydration 处补一次兜住该窗口。
 */
export function seedPublisherConfig(
  gateway: Pick<V4GatewayState, "host">,
  sessionId: string,
  publisher: ConversationTopicPublisher,
): void {
  const getSeed = gateway.host.getSessionConfigSeed;
  if (!getSeed) return;
  try {
    const seed = getSeed.call(gateway.host, sessionId);
    if (seed) publisher.seedConfig(seed);
  } catch (error) {
    gateway.host.onError?.("v4.configSeed", error);
  }
}

/**
 * 运行中 subagent 没有独立 bootstrap record，但 raw child events 会先建立 publisher。
 * publisher 已存在就代表 conversation live 可订阅，不能再把同一 child cold resume 成
 * 第二个 runtime；真正的历史 session 仍由 host record / persisted resume 负责。
 */
export function hasLiveConversation(
  gateway: Pick<V4GatewayState, "detachedLiveSessions" | "host">,
  sessionId: string,
): boolean {
  return gateway.host.sessionExists(sessionId) || gateway.detachedLiveSessions.has(sessionId);
}

export function recordDetachedTurnLifecycle(
  gateway: Pick<V4GatewayState, "detachedLiveSessions" | "detachedTerminalAt" | "now">,
  sessionId: string,
  publisher: ConversationTopicPublisher,
  event: SessionEvent,
): void {
  // 根因：子代理在进入首轮 TurnComplete/TurnError 前提前中止失败时，父会话只收到 SubagentStopped，
  // child publisher 因从未写入 detachedTerminalAt 而永久驻留 detachedLiveSessions 直至父会话关闭。
  if (event.type === SessionEventType.SubagentStopped) {
    const childSessionId = (event.payload as { childSessionId?: unknown } | null)?.childSessionId;
    if (
      typeof childSessionId === "string" &&
      gateway.detachedLiveSessions.has(childSessionId) &&
      !gateway.detachedTerminalAt.has(childSessionId)
    ) {
      gateway.detachedTerminalAt.set(childSessionId, gateway.now());
    }
  }
  if (!gateway.detachedLiveSessions.has(sessionId)) return;
  if (event.type === SessionEventType.TurnStarted) {
    gateway.detachedTerminalAt.delete(sessionId);
  } else if (
    (event.type === SessionEventType.TurnComplete || event.type === SessionEventType.TurnError) &&
    !gateway.detachedTerminalAt.has(sessionId)
  ) {
    // 生命周期跟随归约后的状态，实时和补读终态共用回收标记。
    const phase = publisher.getSnapshot().control.phase;
    if (phase === "completedSuccess" || phase === "completedInterrupted" || phase === "error")
      gateway.detachedTerminalAt.set(sessionId, gateway.now());
  }
}

export async function seedPublisherUsage(
  gateway: Pick<V4GatewayState, "host">,
  sessionId: string,
  publisher: ConversationTopicPublisher,
  persistedMessages?: MessageWithParts[],
  loadedSeed?: SessionUsageSeed | null,
): Promise<void> {
  if (loadedSeed !== undefined) {
    if (loadedSeed) publisher.seedUsage(loadedSeed);
    return;
  }
  const getSeed = gateway.host.getSessionUsageSeed;
  if (!getSeed) return;
  try {
    const seed = await getSeed.call(gateway.host, sessionId, persistedMessages);
    if (seed) publisher.seedUsage(seed);
  } catch (error) {
    gateway.host.onError?.("v4.usageSeed", error);
  }
}

/**
 * Read-First 冷订阅的会话在首个写命令到达时才激活 runtime：
 * 若持久 transcript 未在 resume 中发生修复且阻塞态无变化，且当前投影已完整水合，
 * 则直接补种 runtime 配置并清理延迟标记，保留原 revision / logEpoch / rowId，
 * 避免对已订阅客户端触发整窗重物化与快照闪烁（SessionResumed 已由 sequence 层对齐水位）。
 */
export function tryReuseDeferredHydratedPublisher(
  gateway: Pick<
    V4GatewayState,
    "deferredActivations" | "detachedTerminalAt" | "host" | "hydratedSessions" | "publishers"
  >,
  sessionId: string,
  input: {
    wasDeferred: boolean;
    resumed: boolean;
    recoveryChanged: boolean;
    persistedMessagesReloadRequired?: boolean;
    cliResumeMs: number;
  },
): ConversationTopicPublisher | null {
  if (
    !input.wasDeferred ||
    !input.resumed ||
    input.recoveryChanged ||
    input.persistedMessagesReloadRequired ||
    !gateway.hydratedSessions.has(sessionId)
  ) {
    return null;
  }
  const existing = gateway.publishers.get(sessionId);
  if (!existing || existing.getDroppedContentStreamEventCount() !== 0) return null;
  seedPublisherConfig(gateway, sessionId, existing);
  existing.recordColdResumeMs(input.cliResumeMs);
  gateway.deferredActivations.delete(sessionId);
  gateway.detachedTerminalAt.delete(sessionId);
  return existing;
}
