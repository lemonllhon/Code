import assert from "node:assert/strict";
import test from "node:test";
import type {
  IWindowControllerService,
  LCodeTaskListQuery,
  WindowHostControllerTaskListResult,
  WindowHostControllerFrame,
} from "@lcode/services";
import {
  CONTROLLER_TASKS_INDEX_TOPIC,
  type ControllerResyncParams,
} from "@lcode/shared/lcode-protocol-v4";
import { getWindowControllerTaskListRegistry } from "./windowControllerTaskListRegistry.js";

const version = { controllerRevision: 0, taskListVersionSignature: "v1" };
const query: LCodeTaskListQuery = {
  workspaceScopes: [{ workspacePath: "/fixture" }],
  kind: "active",
  sortBy: "updated",
};
const result = {} as WindowHostControllerTaskListResult;

test("settled Controller queries are LRU bounded; in-flight requests stay single-flight", async () => {
  const calls: string[] = [];
  const blocked = Promise.withResolvers<WindowHostControllerTaskListResult>();
  const controller = {
    listTaskList: async (q: LCodeTaskListQuery) => {
      calls.push(String(q.limit));
      return q.limit === -1 ? blocked.promise : result;
    },
  } as IWindowControllerService;
  const registry = getWindowControllerTaskListRegistry(controller);
  const pendingQuery = { ...query, limit: -1 };
  const pending = registry.list("pending", version, pendingQuery);
  const first = registry.list("old", version, query);
  await first;
  for (let i = 0; i < 80; i++) await registry.list(String(i), version, { ...query, limit: i + 1 });
  assert.equal(registry.list("pending", version, pendingQuery), pending);
  const count = calls.length;
  await registry.list("79", version, query);
  assert.equal(calls.length, count, "hot result still reused");
  assert.notEqual(registry.list("old", version, query), first, "cold completed query evicted");
  blocked.resolve(result);
  await pending;
});

test("Controller failed requests retry and late old failures do not evict the new source", async () => {
  const old = Promise.withResolvers<WindowHostControllerTaskListResult>();
  let calls = 0;
  const controller = {
    listTaskList: () => (++calls === 1 ? old.promise : Promise.resolve(result)),
  } as unknown as IWindowControllerService;
  const registry = getWindowControllerTaskListRegistry(controller);
  const previous = registry.list("same", version, query);
  const next = registry.list(
    "same",
    { ...version, workspaceSourceGenerationSignature: "new-source" },
    query,
  );
  old.reject(new Error("old failed"));
  await assert.rejects(previous);
  await next;
  assert.equal(
    registry.list("same", { ...version, workspaceSourceGenerationSignature: "new-source" }, query),
    next,
  );
  assert.equal(calls, 2);
});

test("Controller folds one replay gap until its snapshot arrives and ignores stale frames", async () => {
  let emit!: (frame: WindowHostControllerFrame) => void;
  const calls: ControllerResyncParams[] = [];
  const acks = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const controller = {
    onDynamicControllerFrame: () => (listener: typeof emit) => {
      emit = listener;
      return { dispose() {} };
    },
    subscribeControllerV4: async ({ topic }: { topic: string }) => ({
      ack: { subscriptionId: topic },
    }),
    unsubscribeControllerV4: async () => {},
    resyncControllerV4: async (params: ControllerResyncParams) => {
      calls.push(params);
      await acks[calls.length - 1]?.promise;
      return {};
    },
  } as unknown as IWindowControllerService;
  const topic = CONTROLLER_TASKS_INDEX_TOPIC;
  const send = (fromSeq: number, toSeq: number, snapshot = false) =>
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq,
      toSeq,
      sentAt: 1,
      payload: snapshot
        ? { kind: "snapshot", snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [] } }
        : { kind: "deltas", deltas: [] },
    } as WindowHostControllerFrame);
  const registry = getWindowControllerTaskListRegistry(controller);
  const dispose = registry.subscribe(() => {});
  try {
    send(0, 10, true);
    await Promise.resolve();
    send(10, 11);
    send(10, 11);
    assert.equal(calls.length, 0);
    send(12, 13);
    send(13, 14);
    assert.equal(calls.length, 1);
    acks[0]!.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    send(14, 15);
    assert.equal(calls.length, 1);
    send(0, 14, true);
    assert.equal(calls.length, 2, "recover a tail newer than the installed snapshot");
    assert.deepEqual(calls[1]?.base, { logEpoch: "epoch", seq: 14 });
    send(0, 15, true);
    send(0, 14, true);
    send(14, 15);
    acks[1]!.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    send(15, 16);
    assert.equal(calls.length, 2);
  } finally {
    acks.forEach((ack) => ack.resolve());
    dispose();
  }
});

test("Controller owns only the acknowledged subscription during replay and teardown", async () => {
  let emit!: (frame: WindowHostControllerFrame) => void;
  const topic = CONTROLLER_TASKS_INDEX_TOPIC;
  const start = Promise.withResolvers<{ ack: { subscriptionId: string } }>();
  const pendingRecovery = Promise.withResolvers<void>();
  const calls: string[] = [];
  const controller = {
    onDynamicControllerFrame: () => (listen: typeof emit) => {
      emit = listen;
      return { dispose() {} };
    },
    subscribeControllerV4: async ({ topic: requestedTopic }: { topic: string }) =>
      requestedTopic === topic ? start.promise : { ack: { subscriptionId: requestedTopic } },
    unsubscribeControllerV4: async () => {},
    resyncControllerV4: async ({ subscriptionId }: ControllerResyncParams) => {
      calls.push(subscriptionId);
      await pendingRecovery.promise;
      return {};
    },
  } as unknown as IWindowControllerService;
  const send = (subscriptionId: string, fromSeq: number, snapshot = false) =>
    emit({
      topic,
      subscriptionId,
      logEpoch: "epoch",
      fromSeq,
      toSeq: fromSeq + 1,
      sentAt: 1,
      payload: snapshot
        ? { kind: "snapshot", snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [] } }
        : { kind: "deltas", deltas: [] },
    } as WindowHostControllerFrame);
  const registry = getWindowControllerTaskListRegistry(controller);
  const dispose = registry.subscribe(() => {});
  send("old", 6, true);
  send("old", 9);
  send("active", 6, true);
  assert.deepEqual(calls, [], "staging cannot recover a subscription before ACK");
  start.resolve({ ack: { subscriptionId: "active" } });
  await new Promise<void>((resolve) => setImmediate(resolve));
  send("old", 10);
  send("active", 7);
  assert.deepEqual(calls, []);
  send("active", 10);
  send("active", 12);
  assert.deepEqual(calls, ["active"]);
  dispose();
  send("active", 11, true);
  pendingRecovery.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["active"], "late completion after stop cannot request a new snapshot");
});

test("Controller ignores lastActivityAt-only heartbeat deltas but invalidates structural changes", async () => {
  let emit!: (frame: WindowHostControllerFrame) => void;
  let listCalls = 0;
  let notifications = 0;
  const topic = CONTROLLER_TASKS_INDEX_TOPIC;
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
  const makeRow = (lastActivityAt: number, phase: "running" | "idle" = "running") => ({
    address: { workspacePath: "/fixture", taskId: "task-1" },
    meta: {
      taskId: "task-1",
      workspacePath: "/fixture",
      title: "Demo",
      createdAt: 100,
      updatedAt: 200,
      status: "running",
      archived: false,
      pinned: false,
    },
    membership: { pinned: false, archived: false, active: true },
    sourceAvailability: "online" as const,
    liveStatus: phase === "running" ? ("running" as const) : ("idle" as const),
    activity: { phase, lastActivityAt, hasBackgroundWork: false },
  });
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
        snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [makeRow(1000)] },
      },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const initialNotifications = notifications;
    const cached = registry.list("active-q", version, query);
    await cached;
    assert.equal(listCalls, 1);

    // 仅刷新 activity.lastActivityAt 的心跳 delta 不应驱逐 queryCache 或触发通知。
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 1,
      toSeq: 2,
      sentAt: 2,
      payload: { kind: "deltas", deltas: [{ op: "task.upserted", task: makeRow(2000) }] },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(notifications, initialNotifications);
    assert.equal(registry.list("active-q", version, query), cached);
    assert.equal(listCalls, 1);

    // 真实状态/阶段变化必须立即失效缓存并通知订阅者。
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 2,
      toSeq: 3,
      sentAt: 3,
      payload: { kind: "deltas", deltas: [{ op: "task.upserted", task: makeRow(3000, "idle") }] },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(notifications, initialNotifications + 1);
    const updatedCached = registry.list("active-q", version, query);
    await updatedCached;
    assert.equal(listCalls, 2);

    // 后续若下发内容与当前投影等价（仅允许心跳时间戳变化）的重复快照，不应清空缓存或触发多余通知。
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 0,
      toSeq: 4,
      sentAt: 4,
      payload: {
        kind: "snapshot",
        snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [makeRow(4000, "idle")] },
      },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(notifications, initialNotifications + 1);
    assert.equal(registry.list("active-q", version, query), updatedCached);
    assert.equal(listCalls, 2);

    // 内容发生真实变化的新快照必须立即失效缓存并通知订阅者。
    emit({
      topic,
      subscriptionId: topic,
      logEpoch: "epoch",
      fromSeq: 0,
      toSeq: 5,
      sentAt: 5,
      payload: {
        kind: "snapshot",
        snapshot: { protocolVersion: 1, logEpoch: "epoch", tasks: [makeRow(5000, "running")] },
      },
    } as unknown as WindowHostControllerFrame);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(notifications, initialNotifications + 2);
    await registry.list("active-q", version, query);
    assert.equal(listCalls, 3);
  } finally {
    dispose();
  }
});
