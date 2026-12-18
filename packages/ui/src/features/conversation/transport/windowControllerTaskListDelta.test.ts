import assert from "node:assert/strict";
import test from "node:test";
import type {
  IWindowControllerService,
  LCodeTaskListQuery,
  WindowHostControllerFrame,
  WindowHostControllerTaskListResult,
} from "@lcode/services";
import {
  CONTROLLER_TASKS_INDEX_TOPIC,
  type WindowHostControllerTaskRow,
} from "@lcode/shared/lcode-protocol-v4";
import { classifyTaskRowDelta, shouldEvictTaskListQuery } from "./windowControllerTaskListDelta.js";
import { getWindowControllerTaskListRegistry } from "./windowControllerTaskListRegistry.js";

function makeRow(
  overrides: {
    updatedAt?: number;
    lastActivityAt?: number;
    phase?: "running" | "idle";
    liveStatus?: "running" | "idle";
    title?: string;
    active?: boolean;
    locked?: boolean;
    pinned?: boolean;
    archived?: boolean;
  } = {},
): WindowHostControllerTaskRow {
  const active = overrides.active ?? true;
  const pinned = overrides.pinned ?? false;
  const archived = overrides.archived ?? false;
  return {
    address: { workspacePath: "/fixture", taskId: "task-1" },
    meta: {
      taskId: "task-1",
      workspacePath: "/fixture",
      title: overrides.title ?? "Demo",
      createdAt: 100,
      updatedAt: overrides.updatedAt ?? 200,
      status: overrides.liveStatus ?? "running",
      ...(overrides.locked !== undefined ? { locked: overrides.locked } : {}),
      archived,
      pinned,
    },
    membership: { pinned, archived, active },
    sourceAvailability: "online",
    liveStatus: overrides.liveStatus ?? "running",
    activity: {
      phase: overrides.phase ?? "running",
      lastActivityAt: overrides.lastActivityAt ?? 1000,
      hasBackgroundWork: false,
    },
  } as unknown as WindowHostControllerTaskRow;
}

test("classifyTaskRowDelta and shouldEvictTaskListQuery distinguish heartbeat, live_activity and structural deltas", () => {
  const base = makeRow({ updatedAt: 200, lastActivityAt: 1000 });
  const heartbeat = makeRow({ updatedAt: 200, lastActivityAt: 2000 });
  const updatedOnly = makeRow({ updatedAt: 300, lastActivityAt: 3000 });
  const phaseChanged = makeRow({
    updatedAt: 400,
    lastActivityAt: 4000,
    phase: "idle",
    liveStatus: "idle",
  });

  assert.deepEqual(classifyTaskRowDelta(base, heartbeat), {
    kind: "heartbeat",
    updatedAtOnly: false,
  });
  const liveClass = classifyTaskRowDelta(base, updatedOnly);
  assert.deepEqual(liveClass, { kind: "live_activity", updatedAtOnly: true });
  assert.deepEqual(classifyTaskRowDelta(base, phaseChanged), {
    kind: "structural",
    updatedAtOnly: false,
  });

  const locked = { ...base, meta: { ...base.meta, locked: true } };
  assert.equal(classifyTaskRowDelta(base, locked).kind, "structural");
  assert.equal(classifyTaskRowDelta(locked, base).kind, "structural");
  assert.equal(classifyTaskRowDelta(base, makeRow({ locked: false })).kind, "heartbeat");

  const activeUpdatedQuery: LCodeTaskListQuery = {
    workspaceScopes: [{ workspacePath: "/fixture" }],
    kind: "active",
    sortBy: "updated",
  };
  const activeCreatedQuery: LCodeTaskListQuery = {
    workspaceScopes: [{ workspacePath: "/fixture" }],
    kind: "active",
    sortBy: "created",
  };
  const archivedQuery: LCodeTaskListQuery = {
    workspaceScopes: [{ workspacePath: "/fixture" }],
    kind: "archived",
    sortBy: "updated",
  };

  assert.equal(
    shouldEvictTaskListQuery(activeUpdatedQuery, base.address, base, updatedOnly, liveClass),
    true,
  );
  assert.equal(
    shouldEvictTaskListQuery(activeCreatedQuery, base.address, base, updatedOnly, liveClass),
    false,
    "sortBy=created query must not be evicted on updatedAt-only delta",
  );
  assert.equal(
    shouldEvictTaskListQuery(archivedQuery, base.address, base, updatedOnly, liveClass),
    false,
    "unrelated archived query must not be evicted by active task update",
  );
});

test("Registry coalesces live_activity updatedAt bursts over 250ms, keeps sortBy=created warm, and flushes immediately on structural delta", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let emit!: (frame: WindowHostControllerFrame) => void;
  let listCalls = 0;
  let notifications = 0;
  const topic = CONTROLLER_TASKS_INDEX_TOPIC;
  const result = {} as WindowHostControllerTaskListResult;
  const version = { controllerRevision: 0, taskListVersionSignature: "v1" };
  const updatedQuery: LCodeTaskListQuery = {
    workspaceScopes: [{ workspacePath: "/fixture" }],
    kind: "active",
    sortBy: "updated",
  };
  const createdQuery: LCodeTaskListQuery = {
    workspaceScopes: [{ workspacePath: "/fixture" }],
    kind: "active",
    sortBy: "created",
  };

  const controller = {
    listTaskList: async () => {
      listCalls += 1;
      return result;
    },
    onDynamicControllerFrame: () => (listener: typeof emit) => {
      emit = listener;
      return { dispose() {} };
    },
    subscribeControllerV4: async ({ topic: requestedTopic }: { topic: string }) => ({
      ack: { subscriptionId: requestedTopic },
    }),
    unsubscribeControllerV4: async () => {},
    resyncControllerV4: async () => ({}),
  } as unknown as IWindowControllerService;

  const registry = getWindowControllerTaskListRegistry(controller);
  const dispose = registry.subscribe(() => {
    notifications += 1;
  });

  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 0,
      toSeq: 1,
      sentAt: 1,
      payload: {
        kind: "snapshot",
        snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [makeRow({ updatedAt: 200 })] },
      },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));

    const address = makeRow().address;
    assert.equal(registry.getTaskRow(address)?.meta.taskId, address.taskId);
    assert.equal(registry.getTaskRow({ ...address, workspaceIdentity: "other-owner" }), undefined);
    assert.equal(
      registry.getTaskRow({ ...address, remoteSessionId: "other-attachment" }),
      undefined,
    );
    const initialNotifications = notifications;
    const cachedUpdated = registry.list("updated-q", version, updatedQuery);
    const cachedCreated = registry.list("created-q", version, createdQuery);
    await Promise.all([cachedUpdated, cachedCreated]);
    assert.equal(listCalls, 2);

    // 连续推送 10 次 updatedAt-only 活跃刷新，应合并为 250ms 后的单次通知，且不驱逐 sortBy=created 缓存。
    for (let index = 1; index <= 10; index += 1) {
      emit({
        topic,
        subscriptionId: topic,
        logEpoch: "epoch",
        fromSeq: index,
        toSeq: index + 1,
        sentAt: index + 1,
        payload: {
          kind: "deltas",
          deltas: [{ op: "task.upserted", task: makeRow({ updatedAt: 200 + index * 10 }) }],
        },
      } as unknown as WindowHostControllerFrame);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(
      notifications,
      initialNotifications,
      "must coalesce live_activity burst instead of firing immediately",
    );
    assert.equal(
      registry.list("created-q", version, createdQuery),
      cachedCreated,
      "sortBy=created query must stay cached across updatedAt-only bursts",
    );

    t.mock.timers.tick(250);
    assert.equal(
      notifications,
      initialNotifications + 1,
      "burst should coalesce into exactly one notification",
    );
    await registry.list("updated-q", version, updatedQuery);
    assert.equal(listCalls, 3);

    // live_activity 之后紧跟 structural 变化：应取消挂起定时器并微任务立即通知，后续不再重复触发。
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 11,
      toSeq: 12,
      sentAt: 12,
      payload: {
        kind: "deltas",
        deltas: [{ op: "task.upserted", task: makeRow({ updatedAt: 500 }) }],
      },
    } as unknown as WindowHostControllerFrame);
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 12,
      toSeq: 13,
      sentAt: 13,
      payload: {
        kind: "deltas",
        deltas: [
          {
            op: "task.upserted",
            task: makeRow({ updatedAt: 500, locked: true }),
          },
        ],
      },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(notifications, initialNotifications + 2);
    assert.equal(registry.getTaskRow(address)?.meta.locked, true);
    assert.notEqual(registry.list("created-q", version, createdQuery), cachedCreated);
    t.mock.timers.tick(300);
    assert.equal(
      notifications,
      initialNotifications + 2,
      "cancelled live_activity timer must not fire a duplicate delayed notification",
    );
  } finally {
    dispose();
  }
});
