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
  matchesTaskListMembershipKind,
  type WindowHostControllerCursor,
  type WindowHostControllerTaskFrame,
  type WindowHostControllerTaskRow,
} from "@lcode/shared/lcode-protocol-v4";
import { logger } from "@/logger.js";
import { createAckActivationBarrier } from "./ackActivationBarrier.js";

interface WindowControllerTaskListRegistry {
  subscribe(listener: () => void): () => void;
  getRevision(): number;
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

function normalizeRowWithoutActivityHeartbeat(row: WindowHostControllerTaskRow): unknown {
  if (!row.activity) return row;
  const { lastActivityAt: _ignored, ...restActivity } = row.activity;
  return { ...row, activity: restActivity };
}

/**
 * 修复依据：运行中任务每秒上报的 sessions-index activity 帧通常只刷新 activity.lastActivityAt，
 * 列表标题、状态、阶段、成员关系和排序均无变化。原先每条心跳都会清空 queryCache 并触发 1Hz
 * window-controller.listTaskList RPC；识别纯心跳增量后仅更新内存行而不驱逐列表缓存。
 */
function isHeartbeatOnlyTaskRowChange(
  previous: WindowHostControllerTaskRow,
  next: WindowHostControllerTaskRow,
): boolean {
  if (
    previous.liveStatus !== next.liveStatus ||
    previous.sourceAvailability !== next.sourceAvailability ||
    previous.membership.pinned !== next.membership.pinned ||
    previous.membership.archived !== next.membership.archived ||
    previous.membership.active !== next.membership.active ||
    previous.meta.updatedAt !== next.meta.updatedAt ||
    previous.meta.status !== next.meta.status ||
    previous.meta.title !== next.meta.title
  ) {
    return false;
  }
  return (
    JSON.stringify(normalizeRowWithoutActivityHeartbeat(previous)) ===
    JSON.stringify(normalizeRowWithoutActivityHeartbeat(next))
  );
}

function queryContainsWorkspace(
  query: LCodeTaskListQuery,
  address: WindowHostControllerTaskRow["address"],
): boolean {
  const workspaceKey = address.workspaceIdentity?.trim() || address.workspacePath;
  return query.workspaceScopes.some(
    (scope) => (scope.workspaceIdentity?.trim() || scope.workspacePath) === workspaceKey,
  );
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

/** 一个 Controller proxy 对应一个共享观察器；所有列表 hook 只消费其 revision。 */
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
  let revision = 0;
  let started = false;
  let generation = 0;
  let notificationScheduled = false;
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

  const notifyOnce = (): void => {
    if (notificationScheduled) return;
    notificationScheduled = true;
    queueMicrotask(() => {
      notificationScheduled = false;
      if (!started) return;
      revision += 1;
      for (const listener of listeners) listener();
    });
  };

  const stop = (): void => {
    if (!started) return;
    started = false;
    generation += 1;
    frameDisposable?.dispose();
    frameDisposable = null;
    cursors.clear();
    recoveries.clear();
    queryCache.clear();
    taskRows.clear();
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
      let shouldNotify = false;
      if (taskFrame.payload.kind === "snapshot") {
        taskRows.clear();
        for (const row of taskFrame.payload.snapshot.tasks) {
          taskRows.set(taskAddressKey(row.address), row);
        }
        queryCache.clear();
        shouldNotify = true;
      } else {
        for (const delta of taskFrame.payload.deltas) {
          const address = delta.op === "task.upserted" ? delta.task.address : delta.address;
          const key = taskAddressKey(address);
          const previous = taskRows.get(key);
          const next = delta.op === "task.upserted" ? delta.task : undefined;
          if (next) taskRows.set(key, next);
          else taskRows.delete(key);

          if (previous && next && isHeartbeatOnlyTaskRowChange(previous, next)) {
            continue;
          }
          shouldNotify = true;

          for (const [queryKey, cached] of queryCache) {
            const touchesWorkspace = queryContainsWorkspace(cached.query, address);
            if (!touchesWorkspace) continue;
            // 以前任意 task delta 都 clear 全部 query。只有明确掌握旧 row 时，
            // 才按变更前后 membership 精确失效；缺少旧 row 时无法排除它曾属于其他 kind，
            // 因此对当前 workspace 保守失效，避免 timeline/active 留下陈旧项。
            if (
              !previous ||
              matchesTaskListMembershipKind(previous.membership, cached.query.kind) ||
              (next && matchesTaskListMembershipKind(next.membership, cached.query.kind))
            ) {
              queryCache.delete(queryKey);
            }
          }
        }
      }
      // 同一 JavaScript 调度周期内的连续 task frame 合并成一个 renderer revision。
      if (shouldNotify) notifyOnce();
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
