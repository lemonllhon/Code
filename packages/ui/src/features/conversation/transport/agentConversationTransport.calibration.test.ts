import assert from "node:assert/strict";
import test from "node:test";
import { V4_WIRE_PROTOCOL_VERSION } from "@lcode/shared/lcode-protocol-v4";
import { createAgentConversationTransport } from "./agentConversationTransport.js";
import {
  getLocalTtftObserver,
  LocalTtftObserver,
  setLocalTtftObserver,
} from "@/features/conversation/telemetry/localTtftObserver.js";

type TransportAgentService = Parameters<typeof createAgentConversationTransport>[0];

test("TTFT 校时返回空时钟后进入冷却期，避免连续内容帧重复触发 queryConversationCommandsV4", async () => {
  const previousObserver = getLocalTtftObserver();
  const observer = new LocalTtftObserver(() => {});
  observer.enabled = true;
  setLocalTtftObserver(observer);
  let frameHandler: ((frame: unknown) => void) | undefined;
  let clockCalls = 0;

  const agentService = {
    helloConversationV4: async () => ({
      kind: "hello",
      protocolVersion: 3,
      connectionId: "conn-1",
      clientMode: "desktop-continuous",
      deliveryProfile: "continuous",
      serverTime: 1,
      capabilities: {
        nativeDialogs: true,
        localTerminal: true,
        binaryFrames: false,
        compression: "none",
      },
      auth: {},
    }),
    initializeConversationV4: async () => ({}),
    subscribeConversationV4: async () => ({
      ack: {
        subscriptionId: "sub-1",
        topic: "conversation/sess-1",
        logEpoch: "epoch-1",
        snapshotSeq: 0,
      },
    }),
    unsubscribeConversationV4: async () => {},
    queryConversationCommandsV4: async () => {
      clockCalls += 1;
      // 模拟 CLI 尚未就绪或未携带 clock 字段的场景
      return { results: [] };
    },
    onDynamicConversationFrame: () => (listener: (frame: unknown) => void) => {
      frameHandler = listener;
      return { dispose() {} };
    },
    onDynamicLocalTtftFacts: () => () => ({ dispose() {} }),
    onAgentRuntimeRestarted: () => () => ({ dispose() {} }),
  } as unknown as TransportAgentService;

  const workspacePath = `/fixture/ttft-cooldown-${Date.now()}`;
  const transport = createAgentConversationTransport(agentService, { workspacePath });
  const dispose = transport.onFrame(() => {});
  try {
    await transport.subscribe({ topic: "conversation/sess-1" });
    transport.activate("sub-1");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.ok(frameHandler, "应注册 conversation frame 监听");
    assert.equal(clockCalls, 1, "首次握手应发起一次校时探测");

    const emitDelta = (seq: number) =>
      frameHandler!({
        wireVersion: V4_WIRE_PROTOCOL_VERSION,
        kind: "complete",
        deliveryKind: "online",
        logicalFrameId: `frame-${seq}`,
        logicalFrameOrdinal: seq,
        topic: "conversation/sess-1",
        subscriptionId: "sub-1",
        frame: {
          topic: "conversation/sess-1",
          subscriptionId: "sub-1",
          logEpoch: "epoch-1",
          fromSeq: seq - 1,
          toSeq: seq,
          sentAt: Date.now(),
          payload: { kind: "deltas", deltas: [] },
        },
      });

    for (let seq = 1; seq <= 15; seq += 1) {
      emitDelta(seq);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(clockCalls, 1, "冷却期内连续内容帧不得重复调用 queryConversationCommandsV4");
  } finally {
    dispose();
    setLocalTtftObserver(previousObserver);
  }
});
