import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  createRootTraceContext,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { disposeBackgroundWaveCoalescer } from "./background-wave-coalescer.js";

function createTestRuntime(
  root: string,
  deliveryKind: "desktop-continuous" | "web-remote-replayable",
  waveCoalesceMaxWaitMs: number,
  onModelRequest: (request: ModelTextRequest) => ModelTextResult,
) {
  const events: SessionEvent[] = [];
  const model = {
    providerId: "fixture",
    modelId: "fixture",
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    generateText: async (request: ModelTextRequest) => onModelRequest(request),
  } as unknown as Model;
  const runtime = new AgentRuntime(
    createSessionId(),
    {
      workingDirectory: root,
      clientMode: deliveryKind,
      deliveryKind,
      mode: "build",
      modelSelection: { providerId: "fixture", modelId: "fixture" },
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false, waveCoalesceMaxWaitMs },
      titleGeneration: { enabled: false },
      modelStreaming: "off",
      streamingToolExecution: "off",
    },
    {
      modelFactory: () => model,
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
    },
  );
  const internal = runtime as unknown as AgentRuntimeInternal & {
    ensureContextInitialized(): Promise<void>;
  };
  internal.ensureContextInitialized = async () => {};
  return { runtime, internal, events };
}

function registerWaveAgent(
  internal: AgentRuntimeInternal,
  id: string,
  waveId: string,
  status: "running" | "completed" | "failed" = "running",
) {
  internal.runtimeTaskRegistry.register({
    taskId: id,
    agentId: id,
    agentType: "Explore",
    description: `Agent ${id}`,
    startedAt: new Date(),
    status,
    type: "local_agent",
    isBackgrounded: true,
    branchGeneration: internal.branchGeneration,
    waveId,
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${deliveryKind}: multi-agent background wave coalesces into one parent turn when last sibling finishes`, async () => {
    const root = await mkdtemp(join(tmpdir(), "lcode-wave-coalesce-"));
    const requestBodies: string[] = [];
    const { runtime, internal } = createTestRuntime(root, deliveryKind, 5_000, (req) => {
      requestBodies.push(JSON.stringify(req.messages));
      return { text: "synthesized", usage: {}, finishReason: "stop" };
    });
    const traceContext = createRootTraceContext({ sessionId: internal.sessionId });
    try {
      registerWaveAgent(internal, "agent-1", "turn:wave-1", "running");
      registerWaveAgent(internal, "agent-2", "turn:wave-1", "running");
      registerWaveAgent(internal, "agent-3", "turn:wave-1", "running");

      // 1 与 2 先完成时 3 仍在运行：暂缓唤醒，不触发碎片化父轮次。
      internal.runtimeTaskRegistry.update("agent-1", (t) => ({ ...t, status: "completed" }));
      internal.enqueueBackgroundTaskNotification({
        taskId: "agent-1",
        text: "<task-notification>agent-1-result</task-notification>",
        traceContext,
      });
      internal.runtimeTaskRegistry.update("agent-1", (t) => ({ ...t, notified: true }));

      internal.runtimeTaskRegistry.update("agent-2", (t) => ({ ...t, status: "completed" }));
      internal.enqueueBackgroundTaskNotification({
        taskId: "agent-2",
        text: "<task-notification>agent-2-result</task-notification>",
        traceContext,
      });
      internal.runtimeTaskRegistry.update("agent-2", (t) => ({ ...t, notified: true }));

      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(requestBodies.length, 0);

      // 3 完成后，三条结果一次性合并进单次父模型请求。
      internal.runtimeTaskRegistry.update("agent-3", (t) => ({ ...t, status: "completed" }));
      internal.enqueueBackgroundTaskNotification({
        taskId: "agent-3",
        text: "<task-notification>agent-3-result</task-notification>",
        traceContext,
      });
      internal.runtimeTaskRegistry.update("agent-3", (t) => ({ ...t, notified: true }));

      await waitUntil(() => requestBodies.length === 1);
      assert.equal(requestBodies.length, 1);
      assert.match(requestBodies[0]!, /agent-1-result/u);
      assert.match(requestBodies[0]!, /agent-2-result/u);
      assert.match(requestBodies[0]!, /agent-3-result/u);
    } finally {
      disposeBackgroundWaveCoalescer(internal);
      await runtime.closeBrowserSession();
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("single background agent wakes immediately, failure wakes whole wave, user prompt is never blocked, and straggler releases cleanly", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-wave-edge-"));
  const requestBodies: string[] = [];
  const { runtime, internal } = createTestRuntime(root, "desktop-continuous", 50, (req) => {
    requestBodies.push(JSON.stringify(req.messages));
    return { text: "ok", usage: {}, finishReason: "stop" };
  });
  const traceContext = createRootTraceContext({ sessionId: internal.sessionId });
  try {
    // 1) 单后台子代理：无运行中兄弟，零延迟立即唤醒。
    registerWaveAgent(internal, "solo-1", "turn:solo", "completed");
    internal.enqueueBackgroundTaskNotification({
      taskId: "solo-1",
      text: "<task-notification>solo-done</task-notification>",
      traceContext,
    });
    internal.runtimeTaskRegistry.update("solo-1", (t) => ({ ...t, notified: true }));
    await waitUntil(() => requestBodies.length === 1);
    assert.match(requestBodies[0]!, /solo-done/u);

    // 2) 失败立即唤醒整波次（即使另一个兄弟仍在运行）。
    registerWaveAgent(internal, "fail-wave-1", "turn:fail-wave", "running");
    registerWaveAgent(internal, "fail-wave-2", "turn:fail-wave", "running");
    registerWaveAgent(internal, "fail-wave-3", "turn:fail-wave", "running");
    internal.runtimeTaskRegistry.update("fail-wave-1", (t) => ({ ...t, status: "completed" }));
    internal.enqueueBackgroundTaskNotification({
      taskId: "fail-wave-1",
      text: "<task-notification>fw1-ok</task-notification>",
      traceContext,
    });
    internal.runtimeTaskRegistry.update("fail-wave-1", (t) => ({ ...t, notified: true }));
    assert.equal(requestBodies.length, 1);

    internal.runtimeTaskRegistry.update("fail-wave-2", (t) => ({
      ...t,
      status: "failed",
      error: "boom",
    }));
    internal.enqueueBackgroundTaskNotification({
      taskId: "fail-wave-2",
      text: "<task-notification>fw2-failed</task-notification>",
      traceContext,
    });
    internal.runtimeTaskRegistry.update("fail-wave-2", (t) => ({ ...t, notified: true }));
    await waitUntil(() => requestBodies.length === 2);
    assert.match(requestBodies[1]!, /fw1-ok/u);
    assert.match(requestBodies[1]!, /fw2-failed/u);

    // 3) 暂缓波次绝不阻塞用户 prompt，且防长尾窗口到期后自动释放暂缓通知。
    registerWaveAgent(internal, "straggler-1", "turn:straggler", "running");
    registerWaveAgent(internal, "straggler-2", "turn:straggler", "running");
    internal.runtimeTaskRegistry.update("straggler-1", (t) => ({ ...t, status: "completed" }));
    internal.enqueueBackgroundTaskNotification({
      taskId: "straggler-1",
      text: "<task-notification>straggler-1-done</task-notification>",
      traceContext,
    });
    internal.runtimeTaskRegistry.update("straggler-1", (t) => ({ ...t, notified: true }));

    await runtime.executeTurn("user urgent question");
    assert.ok(requestBodies.some((body) => body.includes("user urgent question")));

    await waitUntil(() => requestBodies.some((body) => body.includes("straggler-1-done")));
  } finally {
    disposeBackgroundWaveCoalescer(internal);
    await runtime.closeBrowserSession();
    await rm(root, { recursive: true, force: true });
  }
});
