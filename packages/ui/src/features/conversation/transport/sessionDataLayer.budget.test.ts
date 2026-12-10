import assert from "node:assert/strict";
import test from "node:test";
import { SessionDataLayer } from "./sessionDataLayer.js";
import type { ConversationTransport } from "./transport.js";

function transport(): ConversationTransport {
  let next = 0;
  return {
    subscribe: async () => ({
      ack: { subscriptionId: `sub-${++next}`, mode: "snapshot", logEpoch: "epoch" },
    }),
    activate() {},
    // 生命周期 fixture 不投递内容，但恢复也必须遵守 ACK-only transport 契约。
    resync: async ({ subscriptionId }: Parameters<ConversationTransport["resync"]>[0]) => ({
      ack: { subscriptionId, mode: "snapshot", logEpoch: "epoch" },
    }),
    unsubscribe: async () => {},
    onFrame: () => () => {},
    onAssemblyFault: () => () => {},
    onRuntimeRestart: () => () => {},
  } as unknown as ConversationTransport;
}

test("warm projection budget evicts only unreferenced views; reacquire uses original subscription path", async () => {
  const layer = new SessionDataLayer({
    transport: transport(),
    keepWarmMs: 60_000,
    maxKeepWarmEntries: 2,
  });
  const active = layer.acquire("active");
  const anotherPane = layer.acquire("active");
  const old = layer.acquire("old");
  old.release();
  const hot = layer.acquire("hot");
  hot.release();
  const latest = layer.acquire("latest");
  latest.release();
  assert.equal(old.store.getState().status, "closed");
  assert.equal(old.store.getState().snapshot, null);
  assert.notEqual(active.store.getState().status, "closed");
  assert.equal(layer.size, 3);
  const reopen = layer.acquire("old");
  assert.equal(reopen.openKind, "cold");
  assert.notEqual(reopen.store, old.store);
  active.release();
  assert.notEqual(anotherPane.store.getState().status, "closed");
  anotherPane.release();
  reopen.release();
  layer.dispose();
  await new Promise(setImmediate);
});

test("pending optimistic command protects its original view from count eviction", async () => {
  const layer = new SessionDataLayer({
    transport: transport(),
    keepWarmMs: 60_000,
    maxKeepWarmEntries: 0,
  });
  const pending = layer.acquire("pending");
  pending.store.markCommandPending({ commandId: "send", type: "sendText", issuedAt: 1 });
  pending.release();
  const ordinary = layer.acquire("ordinary");
  ordinary.release();
  assert.notEqual(pending.store.getState().status, "closed");
  assert.equal(ordinary.store.getState().status, "closed");
  const same = layer.acquire("pending");
  assert.equal(same.store, pending.store);
  same.release();
  layer.dispose();
  await new Promise(setImmediate);
});

test("settled non-sendText or failed commands restore warm projection LRU eviction eligibility", async () => {
  const layer = new SessionDataLayer({
    transport: transport(),
    keepWarmMs: 60_000,
    maxKeepWarmEntries: 0,
  });
  const stopped = layer.acquire("stopped-session");
  stopped.store.markCommandPending({ commandId: "stop-1", type: "stop", issuedAt: 1 });
  stopped.store.settleCommand("stop-1");
  stopped.release();
  assert.equal(stopped.store.getState().status, "closed");
  layer.dispose();
  await new Promise(setImmediate);
});

test("a warm view suspends runtime recovery until a pane reacquires it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lifecycle = new Set<(state: "available" | "unavailable") => void>();
  const restarts = new Set<(reason?: "transportReplaced") => void>();
  let subscribed = 0;
  const base = transport();
  const layer = new SessionDataLayer({
    transport: {
      ...base,
      subscribe(params) {
        subscribed++;
        return base.subscribe(params);
      },
      onRuntimeLifecycle(listener) {
        lifecycle.add(listener);
        return () => lifecycle.delete(listener);
      },
      onRuntimeRestart(listener) {
        restarts.add(listener);
        return () => restarts.delete(listener);
      },
    },
  });
  t.after(() => layer.dispose());
  const pane = layer.acquire("session");
  const secondPane = layer.acquire("session");
  await new Promise(setImmediate);
  assert.equal(subscribed, 1);
  pane.release();
  for (const listener of lifecycle) listener("unavailable");
  t.mock.timers.tick(250);
  await new Promise(setImmediate);
  assert.equal(subscribed, 2, "remaining view must reconnect");

  for (const listener of lifecycle) listener("unavailable");
  secondPane.release();
  t.mock.timers.tick(1000);
  for (const listener of lifecycle) listener("available");
  for (const listener of restarts) listener("transportReplaced");
  await new Promise(setImmediate);
  assert.equal(subscribed, 2, "warm view must not issue a new subscription");

  const reopened = layer.acquire("session");
  await new Promise(setImmediate);
  assert.equal(reopened.store, pane.store);
  assert.equal(subscribed, 3);
  reopened.release();
});

test("repeated parent/child switching bounds subscriptions, preserves shared panes and isolates Host connections", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  function trackedTransport() {
    let sequence = 0;
    const subscriptions = new Set<string>();
    let listeners = 0;
    const observe = () => {
      listeners++;
      return () => {
        listeners--;
      };
    };
    return {
      subscriptions,
      get listeners() {
        return listeners;
      },
      port: {
        ...transport(),
        subscribe: async () => {
          const subscriptionId = `sub-${++sequence}`;
          subscriptions.add(subscriptionId);
          return { ack: { subscriptionId, mode: "snapshot" as const, logEpoch: "epoch" } };
        },
        unsubscribe: async (id: string) => {
          subscriptions.delete(id);
        },
        sendCommand: async () => assert.fail("closing views cannot send stop/restart commands"),
        onFrame: observe,
        onAssemblyFault: observe,
        onRuntimeRestart: observe,
      } as ConversationTransport,
    };
  }
  const local = trackedTransport(),
    remote = trackedTransport();
  const layer = new SessionDataLayer({
    transport: local.port,
    keepWarmMs: 30_000,
    maxKeepWarmEntries: 8,
  });
  const other = new SessionDataLayer({ transport: remote.port, keepWarmMs: 30_000 });
  t.after(() => {
    layer.dispose();
    other.dispose();
  });
  const parent = layer.acquire("parent"),
    pane = layer.acquire("parent");
  const remoteParent = other.acquire("parent");
  assert.notEqual(parent.store, remoteParent.store);
  const retired = [];
  for (let round = 0; round < 40; round++) {
    const child = layer.acquire(`child-${round}`);
    await new Promise<void>((done) => setImmediate(done));
    child.release();
    retired.push(child);
    assert.ok(layer.size <= 9);
    assert.ok(local.subscriptions.size <= 9);
    assert.equal(remote.subscriptions.size, 1);
  }
  parent.release();
  t.mock.timers.tick(30_000);
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(layer.size, 1);
  assert.equal(local.subscriptions.size, 1);
  assert.notEqual(pane.store.getState().status, "closed");
  assert.notEqual(remoteParent.store.getState().status, "closed");
  assert.ok(
    retired.every(
      ({ store }) => store.getState().status === "closed" && store.getState().snapshot === null,
    ),
  );
  pane.release();
  remoteParent.release();
  t.mock.timers.tick(30_000);
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(local.subscriptions.size, 0);
  assert.equal(remote.subscriptions.size, 0);
  assert.equal(local.listeners, 1, "only the connection-level frame listener remains");
  layer.dispose();
  other.dispose();
  assert.equal(local.listeners, 0);
  assert.equal(remote.listeners, 0);
});

test("auxiliary keepWarm=false child leases never evict warm main sessions and retain settled usage summaries", async () => {
  const layer = new SessionDataLayer({
    transport: transport(),
    keepWarmMs: 60_000,
    maxKeepWarmEntries: 8,
  });

  // 先打开并释放主父会话，使其进入 8 槽保温池。
  const parent = layer.acquire("sess-parent");
  parent.release();
  assert.equal(layer.size, 1);

  // 模拟后台 Token 统计获取并释放 12 个已完结子会话（超出 maxKeepWarmEntries=8）。
  for (let i = 0; i < 12; i++) {
    const childId = `sess-subagent-${i}`;
    const child = layer.acquire(childId, { keepWarm: false });
    layer.recordSettledUsageSummary(childId, {
      sessionId: childId,
      control: { phase: "completedSuccess" },
      usage: {
        cumulative: { inputTokens: 100 + i, outputTokens: 20 + i },
      },
      rows: { window: [] },
    } as never);
    child.release();
    assert.equal(child.store.getState().status, "closed");
  }

  // 主父会话未被 12 个辅助子租约驱逐，重新切回时仍命中 keep_warm！
  assert.equal(layer.size, 1);
  const reopenedParent = layer.acquire("sess-parent");
  assert.equal(reopenedParent.openKind, "keep_warm");
  assert.equal(reopenedParent.store, parent.store);

  // 12 个子会话的终态用量摘要仍可直接读取（无需重新 subscribe）。
  assert.deepEqual(layer.readSettledUsageSummary("sess-subagent-0"), {
    inputTokens: 100,
    outputTokens: 20,
    known: true,
    averageSpeed: null,
  });

  // 若同一子会话同时被普通只读面板（keepWarm=true）打开，则升级为可保温视图。
  const statsLease = layer.acquire("sess-subagent-shared", { keepWarm: false });
  const drawerLease = layer.acquire("sess-subagent-shared");
  statsLease.release();
  drawerLease.release();
  assert.notEqual(drawerLease.store.getState().status, "closed");

  reopenedParent.release();
  layer.dispose();
  assert.equal(layer.readSettledUsageSummary("sess-subagent-0"), null);
  await new Promise(setImmediate);
});
