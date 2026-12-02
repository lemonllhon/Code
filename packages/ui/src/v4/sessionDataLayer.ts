// SessionDataLayer（纯数据层）。
// Map<topic, SessionStore>，不知道「显示」这回事；生命周期 = 引用计数：
// 有 pane 引用 → 订阅；归零 → 延迟退订（keep-warm，防拖拽/切 pane 抖动）。
// 一个实例对应一条 host 连接；跨 workspace 分屏在 shell 层做
// Map<workspaceKey, SessionDataLayer>，本层不感知 workspace。
import { ConversationProjectionStore } from "@/v4/conversationProjectionStore.js";
import { shouldExposeE2EStoreBridge } from "@/lib/e2eStoreBridge.js";
import type { SessionOpenKind } from "@/lib/sessionOpenArmsTelemetry.js";
import { conversationTopic, type ConversationTransport } from "@/v4/transport.js";
import { logger } from "@/logger.js";
import {
  LiveOutputRateRegistry,
  observeLiveOutputRateStore,
} from "@/v4/composer/liveOutputRateRegistry.js";
import type { CommandsQueryParams, CommandsQueryResult } from "@lcode/shared/lcode-protocol-v4";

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

const SESSION_DATA_LAYER_KEEP_WARM_MS = 30_000;
const E2E_SESSION_DATA_LAYER_KEEP_WARM_MS = 1_000;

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
  private readonly offFrame: () => void;
  private disposed = false;

  constructor(options: SessionDataLayerOptions) {
    this.transport = options.transport;
    this.keepWarmMs = options.keepWarmMs ?? resolveSessionDataLayerKeepWarmMs();
    this.maxKeepWarmEntries = options.maxKeepWarmEntries ?? 8;
    // 连接级单监听：按 topic 扇入到各 store（pane 间共享的正是这一条连接）。
    this.offFrame = this.transport.onFrame((frame, context) => {
      this.entries.get(frame.topic)?.store.handleFrame(frame, context);
    });
  }

  /**
   * 取得 session 的投影 store。首个引用触发 subscribe（新开 pane 就是一次
   * subscribe，与刷新、新设备同一路径）；重复 acquire 共享同一 store（readonly，
   * 同 session 多 pane = 多视图）。
   */
  acquire(sessionId: string): SessionLease {
    if (this.disposed) {
      throw new Error("SessionDataLayer 已释放，不能再 acquire");
    }
    const topic = conversationTopic(sessionId);
    const startedAt = monotonicNow();
    let entry = this.entries.get(topic);
    let openKind: SessionOpenKind;
    if (entry) {
      openKind = entry.keepWarmTimer !== null ? "keep_warm" : "warm";
      entry.refCount++;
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
      entry = { store, refCount: 1, keepWarmTimer: null, stopRateObservation };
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
    this.liveOutputRates.clear();
    logger.lifecycle.info("v4 session data layer dispose completed", {
      event: "v4.session_data.dispose.completed",
      module: "ui.v4.session_data_layer",
      status: "completed",
    });
    await Promise.all(closing);
  }
}
