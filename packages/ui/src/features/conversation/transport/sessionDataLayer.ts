// SessionDataLayer（纯数据层）。
// Map<topic, SessionStore>，不知道「显示」这回事；生命周期 = 引用计数：
// 有 pane 引用 → 订阅；归零 → 延迟退订（keep-warm，防拖拽/切 pane 抖动）。
// 一个实例对应一条 host 连接；跨 workspace 分屏在 shell 层做
// Map<workspaceKey, SessionDataLayer>，本层不感知 workspace。
import { ConversationProjectionStore } from "@/features/conversation/timeline/conversationProjectionStore.js";
import { shouldExposeE2EStoreBridge } from "@/shared/lib/e2eStoreBridge.js";
import type { SessionOpenKind } from "@/features/conversation/model/sessionOpenArmsTelemetry.js";
import { conversationTopic, type ConversationTransport } from "./transport.js";
import { logger } from "@/shared/lib/logger.js";
import {
  LiveOutputRateRegistry,
  observeLiveOutputRateStore,
} from "@/features/composer/core/liveOutputRateRegistry.js";
import {
  extractSettledSessionUsageSummary,
  type SettledSessionUsageSummary,
} from "@/features/composer/core/sessionTokenStats.js";
import type {
  CommandsQueryParams,
  CommandsQueryResult,
  ConversationSnapshot,
} from "@lcode/shared/lcode-protocol-v4";

/** pane 持有的租约；release 幂等。 */
export interface SessionLease {
  readonly sessionId: string;
  readonly store: ConversationProjectionStore;
  /** 由数据层按 projection 生命周期判定，避免 pane 首次 render 时 snapshot 仍为空。 */
  readonly openKind: SessionOpenKind;
  /** pane acquire 的 Renderer 单调时钟起点。 */
  readonly startedAt: number;
  release(): void;
}

interface SessionDataLayerOptions {
  transport: ConversationTransport;
  /** 引用归零后延迟退订窗口（ms），默认 30s。 */
  keepWarmMs?: number;
  /** 仅限制无引用且无待确认提交的暖投影，不限制正在显示的会话。 */
  maxKeepWarmEntries?: number;
}

export interface SessionAcquireOptions {
  /**
   * 引用归零后是否进入 keep-warm 池（默认 true）。
   * 后台子会话 Token 统计传 false：不抢占用户主会话的 8 槽保温池，也不触发 keep_warm_evicted；
   * 若同一会话同时或此前被常规视图以 keepWarm=true 打开，则保留保温资格。
   */
  keepWarm?: boolean;
}

const SESSION_DATA_LAYER_KEEP_WARM_MS = 30_000;
const E2E_SESSION_DATA_LAYER_KEEP_WARM_MS = 1_000;
const MAX_SETTLED_USAGE_SUMMARIES = 256;

function resolveSessionDataLayerKeepWarmMs(
  e2eStoreBridgeEnabled = shouldExposeE2EStoreBridge(),
): number {
  return e2eStoreBridgeEnabled
    ? E2E_SESSION_DATA_LAYER_KEEP_WARM_MS
    : SESSION_DATA_LAYER_KEEP_WARM_MS;
}

interface SessionEntry {
  store: ConversationProjectionStore;
  refCount: number;
  keepWarmEligible: boolean;
  keepWarmTimer: ReturnType<typeof setTimeout> | null;
  stopRateObservation: () => void;
}

function monotonicNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export class SessionDataLayer {
  readonly liveOutputRates = new LiveOutputRateRegistry();
  private readonly transport: ConversationTransport;
  private readonly keepWarmMs: number;
  private readonly maxKeepWarmEntries: number;
  private readonly entries = new Map<string, SessionEntry>();
  private readonly settledUsageSummaries = new Map<string, SettledSessionUsageSummary>();
  private readonly settledSummaryListeners = new Set<() => void>();
  private settledSummaryRevision = 0;
  private readonly offFrame: () => void;
  private disposed = false;

  constructor(options: SessionDataLayerOptions) {
    this.transport = options.transport;
    this.keepWarmMs = options.keepWarmMs ?? resolveSessionDataLayerKeepWarmMs();
    this.maxKeepWarmEntries = options.maxKeepWarmEntries ?? 8;
    // 连接级单监听：按 topic 扇入到各 store（pane 间共享的正是这一条连接）。
    this.offFrame = this.transport.onFrame((frame, context) => {
      const entry = this.entries.get(frame.topic);
      if (!entry) return;
      entry.store.handleFrame(frame, context);
      const snapshot = entry.store.getState().snapshot;
      if (snapshot) {
        this.syncSettledUsageSummaryFromSnapshot(snapshot.sessionId, snapshot);
      }
    });
  }

  /**
   * 取得 session 的投影 store。首个引用触发 subscribe（新开 pane 就是一次
   * subscribe，与刷新、新设备同一路径）；重复 acquire 共享同一 store（readonly，
   * 同 session 多 pane = 多视图）。
   */
  acquire(sessionId: string, options?: SessionAcquireOptions): SessionLease {
    if (this.disposed) {
      throw new Error("SessionDataLayer 已释放，不能再 acquire");
    }
    const keepWarmRequested = options?.keepWarm ?? true;
    const topic = conversationTopic(sessionId);
    const startedAt = monotonicNow();
    let entry = this.entries.get(topic);
    let openKind: SessionOpenKind;
    if (entry) {
      openKind = entry.keepWarmTimer !== null ? "keep_warm" : "warm";
      entry.refCount++;
      if (keepWarmRequested) {
        entry.keepWarmEligible = true;
      }
      if (entry.keepWarmTimer !== null) {
        clearTimeout(entry.keepWarmTimer);
        entry.keepWarmTimer = null;
        entry.store.setViewDemand(true);
      }
    } else {
      const store = new ConversationProjectionStore(topic, this.transport);
      const stopRateObservation = observeLiveOutputRateStore(
        store,
        this.liveOutputRates,
        sessionId,
      );
      entry = {
        store,
        refCount: 1,
        keepWarmEligible: keepWarmRequested,
        keepWarmTimer: null,
        stopRateObservation,
      };
      this.entries.set(topic, entry);
      openKind = "cold";
      // 订阅失败落在 store.state（status=error + retry()），不在这里抛。
      void store.connect({ rendererPrepareStartedAt: startedAt });
    }
    logger.lifecycle.info("v4 session data lease acquired", {
      event: "v4.session_data.acquire",
      keepWarm: entry.keepWarmTimer !== null,
      module: "ui.v4.session_data_layer",
      openKind,
      refCount: entry.refCount,
      sessionId,
      status: "completed",
      topic,
    });

    let released = false;
    return {
      sessionId,
      store: entry.store,
      openKind,
      startedAt,
      release: () => {
        if (released) return;
        released = true;
        this.releaseEntry(topic);
      },
    };
  }

  /** 只读探查当前内存投影，不改动引用计数或订阅生命周期。 */
  peek(sessionId: string): ConversationProjectionStore | null {
    return this.entries.get(conversationTopic(sessionId))?.store ?? null;
  }

  readSettledUsageSummary(sessionId: string): SettledSessionUsageSummary | null {
    const liveSnapshot = this.peek(sessionId)?.getState().snapshot;
    if (liveSnapshot) {
      return extractSettledSessionUsageSummary(liveSnapshot);
    }
    const cached = this.settledUsageSummaries.get(sessionId);
    if (!cached) return null;
    // 命中更新 LRU 顺序，确保活跃父会话的直属子摘要不被旧历史挤出。
    this.settledUsageSummaries.delete(sessionId);
    this.settledUsageSummaries.set(sessionId, cached);
    return cached;
  }

  recordSettledUsageSummary(
    sessionId: string,
    snapshot: ConversationSnapshot | null | undefined,
  ): SettledSessionUsageSummary | null {
    if (this.disposed || !snapshot) return null;
    return this.syncSettledUsageSummaryFromSnapshot(sessionId, snapshot);
  }

  forgetSettledUsageSummary(sessionId: string): void {
    if (this.settledUsageSummaries.delete(sessionId)) {
      this.notifySettledSummaryListeners();
    }
  }

  subscribeSettledUsageSummaries(listener: () => void): () => void {
    this.settledSummaryListeners.add(listener);
    return () => {
      this.settledSummaryListeners.delete(listener);
    };
  }

  getSettledUsageSummaryRevision(): number {
    return this.settledSummaryRevision;
  }

  private notifySettledSummaryListeners(): void {
    this.settledSummaryRevision += 1;
    for (const listener of this.settledSummaryListeners) {
      listener();
    }
  }

  private syncSettledUsageSummaryFromSnapshot(
    sessionId: string,
    snapshot: ConversationSnapshot,
  ): SettledSessionUsageSummary | null {
    const summary = extractSettledSessionUsageSummary(snapshot);
    if (!summary) {
      if (this.settledUsageSummaries.delete(sessionId)) {
        this.notifySettledSummaryListeners();
      }
      return null;
    }
    const previous = this.settledUsageSummaries.get(sessionId);
    if (
      previous &&
      previous.known === summary.known &&
      previous.inputTokens === summary.inputTokens &&
      previous.outputTokens === summary.outputTokens &&
      previous.averageSpeed?.rate === summary.averageSpeed?.rate &&
      previous.averageSpeed?.completedAt === summary.averageSpeed?.completedAt
    ) {
      return previous;
    }
    this.settledUsageSummaries.delete(sessionId);
    this.settledUsageSummaries.set(sessionId, summary);
    while (this.settledUsageSummaries.size > MAX_SETTLED_USAGE_SUMMARIES) {
      const oldestKey = this.settledUsageSummaries.keys().next().value;
      if (oldestKey === undefined) break;
      this.settledUsageSummaries.delete(oldestKey);
    }
    this.notifySettledSummaryListeners();
    return summary;
  }

  /** 当前活跃（含 keep-warm 中）的 session 数，测试与调试观测点。 */
  get size(): number {
    return this.entries.size;
  }

  /** renderer pending-command registry 的只读对账入口；仍复用本 layer 的同一 host connection。 */
  queryCommands(params: CommandsQueryParams): Promise<CommandsQueryResult> {
    return this.transport.queryCommands(params);
  }

  private releaseEntry(topic: string): void {
    const entry = this.entries.get(topic);
    if (!entry) return;
    entry.refCount--;
    if (entry.refCount > 0 || this.disposed) {
      logger.lifecycle.info("v4 session data lease released", {
        event: "v4.session_data.release",
        module: "ui.v4.session_data_layer",
        refCount: entry.refCount,
        status: "completed",
        topic,
      });
      return;
    }
    const finalSnapshot = entry.store.getState().snapshot;
    if (finalSnapshot) {
      this.syncSettledUsageSummaryFromSnapshot(finalSnapshot.sessionId, finalSnapshot);
    }
    // 修复原因：后台子会话统计（keepWarm=false）若进入 8 槽保温池，单次切走带 10 个子代理的父会话就会触发
    // keep_warm_evicted 并把用户刚浏览的主会话驱逐出保温池；无保温资格且无待确认命令时直接关闭退订。
    if (!entry.keepWarmEligible && entry.store.getState().optimisticCommands.length === 0) {
      this.entries.delete(topic);
      entry.stopRateObservation();
      void entry.store.close();
      logger.lifecycle.info("v4 session data lease released", {
        event: "v4.session_data.release",
        module: "ui.v4.session_data_layer",
        refCount: 0,
        status: "closed_auxiliary",
        topic,
      });
      return;
    }
    // 关 pane ≠ 停 session：这里只是退订视图，session 在 CLI 里照跑。
    entry.store.setViewDemand(false);
    entry.keepWarmTimer = setTimeout(() => {
      if (this.entries.get(topic) !== entry || entry.refCount !== 0) return;
      this.entries.delete(topic);
      entry.stopRateObservation();
      logger.lifecycle.info("v4 session data keep-warm expired", {
        event: "v4.session_data.keep_warm_expired",
        module: "ui.v4.session_data_layer",
        refCount: 0,
        status: "completed",
        topic,
      });
      void entry.store.close();
    }, this.keepWarmMs);
    // 30 秒内快速切换大量长会话仍会累积重型 snapshot；数量预算只回收无 pane 的派生视图。
    this.entries.delete(topic);
    this.entries.set(topic, entry);
    const eligible = [...this.entries].filter(
      ([, candidate]) =>
        candidate.refCount === 0 && candidate.store.getState().optimisticCommands.length === 0,
    );
    for (const [oldTopic, candidate] of eligible.slice(
      0,
      Math.max(0, eligible.length - this.maxKeepWarmEntries),
    )) {
      if (candidate.keepWarmTimer !== null) clearTimeout(candidate.keepWarmTimer);
      candidate.keepWarmTimer = null;
      this.entries.delete(oldTopic);
      candidate.stopRateObservation();
      void candidate.store.close();
      logger.lifecycle.info("v4 session data warm projection evicted", {
        event: "v4.session_data.keep_warm_evicted",
        module: "ui.v4.session_data_layer",
        status: "completed",
      });
    }
    logger.lifecycle.info("v4 session data lease released", {
      event: "v4.session_data.release",
      keepWarmMs: this.keepWarmMs,
      module: "ui.v4.session_data_layer",
      refCount: 0,
      status: "keep_warm",
      topic,
    });
  }

  /** 连接销毁时清场（window/workspace 卸载）。 */
  dispose(): void {
    void this.disposeAndWait();
  }

  async disposeAndWait(): Promise<void> {
    if (this.disposed) return;
    logger.lifecycle.info("v4 session data layer dispose started", {
      entryCount: this.entries.size,
      event: "v4.session_data.dispose.started",
      module: "ui.v4.session_data_layer",
      status: "started",
    });
    this.disposed = true;
    this.offFrame();
    const closing = [];
    for (const entry of this.entries.values()) {
      if (entry.keepWarmTimer !== null) {
        clearTimeout(entry.keepWarmTimer);
      }
      entry.stopRateObservation();
      closing.push(entry.store.close());
    }
    this.entries.clear();
    this.settledUsageSummaries.clear();
    this.settledSummaryListeners.clear();
    this.liveOutputRates.clear();
    logger.lifecycle.info("v4 session data layer dispose completed", {
      event: "v4.session_data.dispose.completed",
      module: "ui.v4.session_data_layer",
      status: "completed",
    });
    await Promise.all(closing);
  }
}
