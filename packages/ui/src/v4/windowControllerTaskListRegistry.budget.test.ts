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
