import assert from "node:assert/strict";
import test from "node:test";
import { V4_WIRE_PROTOCOL_VERSION } from "@lcode/shared/lcode-protocol-v4";
import { createAgentConversationTransport } from "./agentConversationTransport.js";
import { createAgentSessionsIndexTransport } from "./agentSessionsIndexTransport.js";

type ConversationAgentService = Parameters<typeof createAgentConversationTransport>[0];
type SessionsIndexAgentService = Parameters<typeof createAgentSessionsIndexTransport>[0];

function createMockRuntimeEvents() {
  const lifecycleListeners = new Set<
    (event: { workspaceKey: string; state: "available" | "unavailable" }) => void
  >();
  const restartListeners = new Set<(event: { workspaceKey: string }) => void>();
  return {
    onAgentRuntimeLifecycle: (
      listener: (event: { workspaceKey: string; state: "available" | "unavailable" }) => void,
    ) => {
      lifecycleListeners.add(listener);
      return { dispose: () => lifecycleListeners.delete(listener) };
    },
    onAgentRuntimeRestarted: (listener: (event: { workspaceKey: string }) => void) => {
      restartListeners.add(listener);
      return { dispose: () => restartListeners.delete(listener) };
    },
    emitLifecycle(workspaceKey: string, state: "available" | "unavailable") {
      for (const listener of lifecycleListeners) listener({ workspaceKey, state });
    },
    emitRestarted(workspaceKey: string) {
      for (const listener of restartListeners) listener({ workspaceKey });
    },
  };
}

const baseHello = {
  kind: "hello" as const,
  protocolVersion: 3,
  connectionId: "conn-1",
  clientMode: "desktop-continuous" as const,
  deliveryProfile: "continuous" as const,
  serverTime: 1,
  capabilities: {
    nativeDialogs: true,
    localTerminal: true,
    binaryFrames: false,
    compression: "none" as const,
  },
  auth: {},
};

test("agentConversationTransport: 空闲回收后冷启 Gen 2 期间触发 runtimeRestarted/available 不误杀本次订阅 ACK", async () => {
  const workspacePath = `/fixture/cold-respawn-${Date.now()}`;
  const events = createMockRuntimeEvents();
  let frameHandler: ((frame: unknown) => void) | undefined;
  let subscribeStarted = Promise.withResolvers<void>();
  let releaseSubscribe = Promise.withResolvers<void>();

  const agentService = {
    helloConversationV4: async () => baseHello,
    initializeConversationV4: async () => ({}),
    subscribeConversationV4: async () => {
      subscribeStarted.resolve();
      // 模拟 Host 冷启动 Gen 2 进程：在 ACK 返回之前先触发 runtimeRestarted + available
      await releaseSubscribe.promise;
      return {
        ack: {
          subscriptionId: "sub-gen2",
          topic: "conversation/sess-1",
          logEpoch: "epoch-2",
          snapshotSeq: 0,
        },
      };
    },
    unsubscribeConversationV4: async () => {},
    onDynamicConversationFrame: () => (listener: (frame: unknown) => void) => {
      frameHandler = listener;
      return { dispose() {} };
    },
    onDynamicLocalTtftFacts: () => () => ({ dispose() {} }),
    onAgentRuntimeRestarted: events.onAgentRuntimeRestarted,
    onAgentRuntimeLifecycle: events.onAgentRuntimeLifecycle,
  } as unknown as ConversationAgentService;

  const transport = createAgentConversationTransport(agentService, { workspacePath });
  const delivered: string[] = [];
  const offFrame = transport.onFrame((frame) => delivered.push(frame.subscriptionId));
  const offLifecycle = transport.onRuntimeLifecycle!(() => {});
  const offRestart = transport.onRuntimeRestart(() => {});

  try {
    // 1. 先发生 Gen 1 空闲退出（unavailable），随后发起冷订阅
    events.emitLifecycle(workspacePath, "unavailable");
    const pendingSub = transport.subscribe({ topic: "conversation/sess-1" });
    await subscribeStarted.promise;

    // 2. Host 启动 Gen 2：在 ACK 到达前发出 runtimeRestarted + available，并推一帧初始 wire
    events.emitRestarted(workspacePath);
    events.emitLifecycle(workspacePath, "available");
    frameHandler?.({
      wireVersion: V4_WIRE_PROTOCOL_VERSION,
      kind: "complete",
      deliveryKind: "initial",
      logicalFrameId: "frame-1",
      logicalFrameOrdinal: 1,
      topic: "conversation/sess-1",
      subscriptionId: "sub-gen2",
      frame: {
        topic: "conversation/sess-1",
        subscriptionId: "sub-gen2",
        logEpoch: "epoch-2",
        fromSeq: 0,
        toSeq: 1,
        sentAt: Date.now(),
        payload: { kind: "deltas", deltas: [] },
      },
    });
    releaseSubscribe.resolve();

    const result = await pendingSub;
    assert.equal(result.ack.subscriptionId, "sub-gen2");
    transport.activate("sub-gen2");
    assert.deepEqual(delivered, ["sub-gen2"]);

    // 3. 在途订阅期间若发生真正的 unavailable（进程崩溃/回收），仍准确拒绝迟到 ACK
    subscribeStarted = Promise.withResolvers<void>();
    releaseSubscribe = Promise.withResolvers<void>();
    const staleSub = transport.subscribe({ topic: "conversation/sess-1" });
    await subscribeStarted.promise;
    events.emitLifecycle(workspacePath, "unavailable");
    releaseSubscribe.resolve();
    await assert.rejects(staleSub, /fault\.subscription\.runtimeRestarted/);
  } finally {
    offFrame();
    offLifecycle();
    offRestart();
  }
});

test("agentSessionsIndexTransport: 冷启 available/runtimeRestarted 不误杀在途订阅，unavailable 精确失效", async () => {
  const workspacePath = `/fixture/sessions-index-respawn-${Date.now()}`;
  const events = createMockRuntimeEvents();
  let subscribeStarted = Promise.withResolvers<void>();
  let releaseSubscribe = Promise.withResolvers<void>();

  const agentService = {
    helloConversationV4: async () => baseHello,
    initializeConversationV4: async () => ({}),
    subscribeSessionsIndexV4: async () => {
      subscribeStarted.resolve();
      await releaseSubscribe.promise;
      return {
        ack: {
          subscriptionId: "idx-sub-2",
          topic: `sessions-index/${workspacePath}`,
          logEpoch: "epoch-2",
          snapshotSeq: 0,
        },
      };
    },
    unsubscribeSessionsIndexV4: async () => {},
    onDynamicSessionsIndexFrame: () => () => ({ dispose() {} }),
    onAgentRuntimeRestarted: events.onAgentRuntimeRestarted,
    onAgentRuntimeLifecycle: events.onAgentRuntimeLifecycle,
  } as unknown as SessionsIndexAgentService;

  const transport = createAgentSessionsIndexTransport(agentService, { workspacePath });
  const offLifecycle = transport.onRuntimeLifecycle!(() => {});
  const offRestart = transport.onRuntimeRestart(() => {});

  try {
    events.emitLifecycle(workspacePath, "unavailable");
    const subPromise = transport.subscribe({});
    await subscribeStarted.promise;
    events.emitRestarted(workspacePath);
    events.emitLifecycle(workspacePath, "available");
    releaseSubscribe.resolve();

    const result = await subPromise;
    assert.equal(result.ack.subscriptionId, "idx-sub-2");

    // 真正 unavailable 时必须拒绝迟到 ACK
    subscribeStarted = Promise.withResolvers<void>();
    releaseSubscribe = Promise.withResolvers<void>();
    const staleSub = transport.subscribe({});
    await subscribeStarted.promise;
    events.emitLifecycle(workspacePath, "unavailable");
    releaseSubscribe.resolve();
    await assert.rejects(staleSub, /fault\.subscription\.runtimeRestarted/);
  } finally {
    offLifecycle();
    offRestart();
  }
});

test("agentConversationTransport: 无 onAgentRuntimeLifecycle 时保留 onAgentRuntimeRestarted 兼容失效回退", async () => {
  const workspacePath = `/fixture/legacy-restart-${Date.now()}`;
  const events = createMockRuntimeEvents();
  const subscribeStarted = Promise.withResolvers<void>();
  const releaseSubscribe = Promise.withResolvers<void>();

  const agentService = {
    helloConversationV4: async () => baseHello,
    initializeConversationV4: async () => ({}),
    subscribeConversationV4: async () => {
      subscribeStarted.resolve();
      await releaseSubscribe.promise;
      return {
        ack: {
          subscriptionId: "sub-legacy",
          topic: "conversation/sess-1",
          logEpoch: "epoch-1",
          snapshotSeq: 0,
        },
      };
    },
    unsubscribeConversationV4: async () => {},
    onDynamicConversationFrame: () => () => ({ dispose() {} }),
    onDynamicLocalTtftFacts: () => () => ({ dispose() {} }),
    onAgentRuntimeRestarted: events.onAgentRuntimeRestarted,
  } as unknown as ConversationAgentService;

  const transport = createAgentConversationTransport(agentService, { workspacePath });
  const offRestart = transport.onRuntimeRestart(() => {});
  try {
    const pendingSub = transport.subscribe({ topic: "conversation/sess-1" });
    await subscribeStarted.promise;
    events.emitRestarted(workspacePath);
    releaseSubscribe.resolve();
    await assert.rejects(pendingSub, /fault\.subscription\.runtimeRestarted/);
  } finally {
    offRestart();
  }
});
