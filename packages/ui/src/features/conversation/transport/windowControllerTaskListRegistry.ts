import type {
  IWindowControllerService,
  WindowHostControllerFrame,
  WindowHostControllerTaskListResult,
  LCodeTaskListQuery,
} from "@lcode/services";
import {
  CONTROLLER_TASKS_INDEX_TOPIC,
  CONTROLLER_WORKSPACES_TOPIC,
  controllerResyncResultSchema,
  isWindowHostControllerFrameGap,
  type WindowHostControllerCursor,
  type WindowHostControllerTaskFrame,
  type WindowHostControllerTaskRow,
} from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/shared/lib/logger.js";
import { createAckActivationBarrier } from "./ackActivationBarrier.js";
import {
  classifyTaskRowDelta,
  isTaskSnapshotEquivalent,
  shouldEvictTaskListQuery,
} from "./windowControllerTaskListDelta.js";

interface WindowControllerTaskListRegistry {
  subscribe(listener: () => void): () => void;
  getRevision(): number;
  getTaskRow(
    address: WindowHostControllerTaskRow["address"],
  ): WindowHostControllerTaskRow | undefined;
  list(
    queryKey: string,
    version: WindowControllerTaskListVersion,
    query: LCodeTaskListQuery,
  ): Promise<WindowHostControllerTaskListResult>;
}

export interface WindowControllerTaskListVersion {
  controllerRevision: number;
  taskListVersionSignature: string;
  /** 只用于让连接前缓存随 remote session 换代失效，不参与 workspace identity。 */
  workspaceSourceGenerationSignature?: string;
  manualRefreshSerial?: number;
}

const registries = new WeakMap<object, WindowControllerTaskListRegistry>();
const SETTLED_QUERY_LIMIT = 40;
/** 运行中任务高频 updatedAt/activity 帧合批窗口，避免单秒突发数十次重复 listTaskList RPC。 */
const LIVE_ACTIVITY_COALESCE_MS = 250;

interface SubscriptionRecovery {
  requestPending: boolean;
  awaitingSnapshot: boolean;
  highWater?: { logEpoch: string; seq: number };
}

function taskAddressKey(address: WindowHostControllerTaskRow["address"]): string {
  return JSON.stringify([
    address.remoteSessionId ?? "local",
    address.workspaceIdentity?.trim() || address.workspacePath,
    address.taskId,
  ]);
}

function cacheVersionKey(version: WindowControllerTaskListVersion): string {
  // Controller frame 只负责触发 hook 重读；具体 query 是否失效由 delta scope/membership 决定。
  // 若把全局 controllerRevision 放进缓存 key，一个 timeline live delta 仍会让 pinned/archived
  // 全部 miss，重新制造每个 frame 多轮 Host RPC。legacy/manual 版本继续保留强制刷新语义。
  return JSON.stringify({
    taskListVersionSignature: version.taskListVersionSignature,
    workspaceSourceGenerationSignature: version.workspaceSourceGenerationSignature,
    manualRefreshSerial: version.manualRefreshSerial,
  });
}

/** 一个 Controller proxy 对应一个共享观察器；列表订阅 revision，单任务读者可选择行内字段。 */
export function getWindowControllerTaskListRegistry(
  controller: IWindowControllerService,
): WindowControllerTaskListRegistry {
  const key = controller as object;
  const existing = registries.get(key);
  if (existing) return existing;

  const listeners = new Set<() => void>();
  const cursors = new Map<string, WindowHostControllerCursor>();
  const recoveries = new Map<string, SubscriptionRecovery>();
  const subscriptionIds = new Set<string>();
  const queryCache = new Map<
    string,
    {
      versionKey: string;
      promise: Promise<WindowHostControllerTaskListResult>;
      query: LCodeTaskListQuery;
      settled: boolean;
    }
  >();
  const taskRows = new Map<string, WindowHostControllerTaskRow>();
  let hasAppliedSnapshot = false;
  let revision = 0;
  let started = false;
  let generation = 0;
  let notificationScheduled = false;
  let liveCoalesceTimer: ReturnType<typeof setTimeout> | null = null;
  let frameDisposable: { dispose(): void } | null = null;

  const pruneQueries = (): void => {
    // 上层 Query store 已有预算，但本 registry 仍会用 Promise 强引用所有历史查询结果。
    // 只驱逐可重新读取的已结算结果；在途单飞不因 LRU 压力变成重复 RPC。
    let settled = [...queryCache.values()].filter((entry) => entry.settled).length;
    for (const [key, entry] of queryCache) {
      if (settled <= SETTLED_QUERY_LIMIT) break;
      if (!entry.settled) continue;
      queryCache.delete(key);
      settled--;
    }
  };

  const clearLiveCoalesceTimer = (): void => {
    if (liveCoalesceTimer !== null) {
      clearTimeout(liveCoalesceTimer);
      liveCoalesceTimer = null;
    }
  };

  const notifyOnce = (): void => {
    clearLiveCoalesceTimer();
    if (notificationScheduled) return;
    notificationScheduled = true;
    queueMicrotask(() => {
      notificationScheduled = false;
      if (!started) return;
      revision += 1;
      for (const listener of listeners) listener();
    });
  };

  const notifyLiveCoalesced = (): void => {
    if (notificationScheduled || liveCoalesceTimer !== null) return;
    liveCoalesceTimer = setTimeout(() => {
      liveCoalesceTimer = null;
      if (!started) return;
      revision += 1;
      for (const listener of listeners) listener();
    }, LIVE_ACTIVITY_COALESCE_MS);
  };

  const stop = (): void => {
    if (!started) return;
    started = false;
    generation += 1;
    clearLiveCoalesceTimer();
    frameDisposable?.dispose();
    frameDisposable = null;
    cursors.clear();
    recoveries.clear();
    queryCache.clear();
    taskRows.clear();
    hasAppliedSnapshot = false;
    const ids = Array.from(subscriptionIds);
    subscriptionIds.clear();
    for (const subscriptionId of ids) {
      void controller.unsubscribeControllerV4({ subscriptionId }).catch(() => {});
    }
  };

  const start = (): void => {
    if (started) return;
    started = true;
    const startGeneration = ++generation;
    const continueRecovery = (subscriptionId: string, recovery: SubscriptionRecovery): void => {
      if (recovery.requestPending || recovery.awaitingSnapshot) return;
      if (!recovery.highWater) {
        recoveries.delete(subscriptionId);
        return;
      }
      const cursor = cursors.get(subscriptionId);
      recovery.requestPending = true;
      recovery.awaitingSnapshot = true;
      void controller
        .resyncControllerV4({
          subscriptionId,
          base: cursor ? { logEpoch: cursor.logEpoch, seq: cursor.seq } : null,
          forceSnapshot: true,
          snapshotInReply: true,
        })
        .then((result) => {
          if (recoveries.get(subscriptionId) !== recovery) return;
          // 旧 Host 从事件发送快照。新 Host 直接回包，沿同一 ACK 门应用，避免丢通知卡住恢复。
          if (result.snapshot !== undefined) {
            const parsed = controllerResyncResultSchema.safeParse(result);
            const snapshot = parsed.success ? parsed.data.snapshot : undefined;
            if (!snapshot || snapshot.subscriptionId !== subscriptionId)
              throw new Error("Invalid Controller recovery snapshot");
            barrier.accept(snapshot);
          }
          recovery.requestPending = false;
          continueRecovery(subscriptionId, recovery);
        })
        .catch((error) => {
          if (recoveries.get(subscriptionId) !== recovery) return;
          recoveries.delete(subscriptionId);
          logger.warn("[windowControllerTaskListRegistry] Controller gap resync 失败", error);
        });
    };
    const barrier = createAckActivationBarrier<WindowHostControllerFrame>((frame) => {
      if (!started || generation !== startGeneration) return;
      const cursor = cursors.get(frame.subscriptionId);
      const recovery = recoveries.get(frame.subscriptionId);
      const snapshot = frame.payload.kind === "snapshot";
      // replayable 可能送来旧增量或旧快照。已经见过的序号无需按 gap 恢复，也不能回退投影。
      if (
        cursor?.logEpoch === frame.logEpoch &&
        (frame.toSeq < cursor.seq ||
          (frame.toSeq === cursor.seq && !(snapshot && recovery?.awaitingSnapshot)))
      )
        return;
      if (
        !snapshot &&
        (!cursor || recovery?.awaitingSnapshot || isWindowHostControllerFrameGap(cursor, frame))
      ) {
        const waiting: SubscriptionRecovery = recovery ?? {
          requestPending: false,
          awaitingSnapshot: false,
        };
        if (waiting.highWater?.logEpoch !== frame.logEpoch || waiting.highWater.seq < frame.toSeq) {
          waiting.highWater = { logEpoch: frame.logEpoch, seq: frame.toSeq };
        }
        recoveries.set(frame.subscriptionId, waiting);
        continueRecovery(frame.subscriptionId, waiting);
        return;
      }
      cursors.set(frame.subscriptionId, {
        subscriptionId: frame.subscriptionId,
        logEpoch: frame.logEpoch,
        seq: frame.toSeq,
      });
      if (recovery) {
        if (snapshot) recovery.awaitingSnapshot = false;
        const highWater = recovery.highWater;
        if (
          highWater &&
          (highWater.logEpoch === frame.logEpoch ? highWater.seq <= frame.toSeq : snapshot)
        )
          delete recovery.highWater;
      }
      if (frame.topic === CONTROLLER_WORKSPACES_TOPIC) {
        // workspace facts 不出现在 task list result；source 上下线/移除会另发 tasks-index delta。
        if (recovery) continueRecovery(frame.subscriptionId, recovery);
        return;
      }
      const taskFrame = frame as WindowHostControllerTaskFrame;
      let notifyMode: "none" | "coalesced" | "immediate" = "none";
      if (taskFrame.payload.kind === "snapshot") {
        // 首次快照照常清空缓存并通知；后续若内容与当前行投影完全等价（仅允许心跳时间戳变化），
        // 仅更新行投影但不清空 queryCache、不触发多余 listTaskList RPC。
        const nextTasks = taskFrame.payload.snapshot.tasks;
        const equivalent =
          hasAppliedSnapshot && isTaskSnapshotEquivalent(taskRows, nextTasks, taskAddressKey);
        taskRows.clear();
        for (const row of nextTasks) {
          taskRows.set(taskAddressKey(row.address), row);
        }
        hasAppliedSnapshot = true;
        if (!equivalent) {
          queryCache.clear();
          notifyMode = "immediate";
        }
      } else {
        for (const delta of taskFrame.payload.deltas) {
          const address = delta.op === "task.upserted" ? delta.task.address : delta.address;
          const key = taskAddressKey(address);
          const previous = taskRows.get(key);
          const next = delta.op === "task.upserted" ? delta.task : undefined;
          if (next) taskRows.set(key, next);
          else taskRows.delete(key);

          const deltaClass = classifyTaskRowDelta(previous, next);
          if (deltaClass.kind === "heartbeat") {
            continue;
          }
          notifyMode =
            deltaClass.kind === "structural"
              ? "immediate"
              : notifyMode === "immediate"
                ? "immediate"
                : "coalesced";

          for (const [queryKey, cached] of queryCache) {
            if (shouldEvictTaskListQuery(cached.query, address, previous, next, deltaClass)) {
              queryCache.delete(queryKey);
            }
          }
        }
      }
      // 结构性变更微任务立即刷新；运行中任务高频 updatedAt/activity 帧短窗口合批，抑制 RPC 风暴。
      if (notifyMode === "immediate") notifyOnce();
      else if (notifyMode === "coalesced") notifyLiveCoalesced();
      if (recovery) continueRecovery(frame.subscriptionId, recovery);
    });
    const upstream = controller.onDynamicControllerFrame()((frame) => barrier.accept(frame));
    frameDisposable = {
      dispose() {
        upstream.dispose();
        barrier.clear();
      },
    };
    void Promise.all(
      [CONTROLLER_WORKSPACES_TOPIC, CONTROLLER_TASKS_INDEX_TOPIC].map(async (topic) => {
        // Host 可能先发首帧再回 ACK。只让已确认的订阅推进游标，避免旧 attachment 的帧重建恢复任务。
        const pending = barrier.begin(topic);
        let subscriptionId: string | undefined;
        try {
          const { ack } = await controller.subscribeControllerV4({
            topic,
            visibility: "foreground",
          });
          subscriptionId = ack.subscriptionId;
          if (!started || generation !== startGeneration) {
            await controller.unsubscribeControllerV4({ subscriptionId });
            return;
          }
          barrier.bind(pending, subscriptionId);
          subscriptionIds.add(subscriptionId);
          barrier.activate(subscriptionId);
        } catch (error) {
          barrier.cancel(pending);
          if (subscriptionId && started && generation === startGeneration) {
            barrier.forget(subscriptionId);
            subscriptionIds.delete(subscriptionId);
            await controller.unsubscribeControllerV4({ subscriptionId }).catch(() => {});
          }
          throw error;
        }
      }),
    ).catch((error) =>
      logger.warn("[windowControllerTaskListRegistry] Controller subscribe 失败", error),
    );
  };

  const registry: WindowControllerTaskListRegistry = {
    subscribe(listener) {
      listeners.add(listener);
      start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
    getRevision() {
      return revision;
    },
    getTaskRow(address) {
      return taskRows.get(taskAddressKey(address));
    },
    list(queryKey, version, query) {
      const versionKey = cacheVersionKey(version);
      const cached = queryCache.get(queryKey);
      if (cached?.versionKey === versionKey) {
        queryCache.delete(queryKey);
        queryCache.set(queryKey, cached);
        return cached.promise;
      }
      const promise = controller.listTaskList(query);
      const entry = { versionKey, promise, query, settled: false };
      queryCache.set(queryKey, entry);
      void promise.then(
        () => {
          if (queryCache.get(queryKey) !== entry) return;
          entry.settled = true;
          pruneQueries();
        },
        () => {
          if (queryCache.get(queryKey) === entry) queryCache.delete(queryKey);
        },
      );
      return promise;
    },
  };
  registries.set(key, registry);
  return registry;
}
