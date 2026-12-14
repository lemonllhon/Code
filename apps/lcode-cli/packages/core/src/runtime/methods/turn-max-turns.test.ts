import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "../agent-runtime.js";

function createFakeRuntimeModel(
  handler: (callIndex: number, request: ModelTextRequest) => Promise<ModelTextResult>,
): Model {
  let callIndex = 0;
  return {
    providerId: "test",
    modelId: "test-max-turns",
    options: {},
    optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128_000,
      inputFormat: { supportsText: true },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsMidConversationSystem: true,
    },
    generateText: async (request: ModelTextRequest) => handler(callIndex++, request),
    streamText: async function* (request: ModelTextRequest) {
      const result = await handler(callIndex++, request);
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      if (result.text) yield { type: "text_delta", text: result.text };
      yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
    },
  } as unknown as Model;
}

test("AgentRuntime enforces config.maxTurns with wrap-up tools=[] and ignores hallucinated tool calls on the final step", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-"));
  const events: SessionEvent[] = [];

  const seenToolCounts: number[] = [];
  const seenWrapUpReminder: boolean[] = [];
  const model = createFakeRuntimeModel(async (callIndex, request) => {
    const tools = request.tools ?? [];
    seenToolCounts.push(tools.length);
    seenWrapUpReminder.push(
      JSON.stringify(request.messages).includes("Final turn budget reached (2 steps)"),
    );

    if (callIndex === 0) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [
          {
            id: "tc_max_turns_1",
            name: "Glob",
            input: { pattern: "*.nonexistent" },
          },
        ],
        usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
      };
    }

    // 即使最后一轮模型无视 tools=[] 仍幻觉出工具调用，Runtime 也必须拦截并直接收口退出。
    return {
      text: "",
      finishReason: "tool-calls",
      toolCalls: [
        {
          id: "tc_max_turns_hallucinated",
          name: "Glob",
          input: { pattern: "*" },
        },
      ],
      usage: { inputTokens: 120, outputTokens: 15, totalTokens: 135 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_1"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "off",
      streamingToolExecution: "off",
      maxTurns: 2,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const result = await runtime.executeTurn("请审查当前目录", undefined, { abortSignal: t.signal });
  assert.equal(seenToolCounts.length, 2, "must stop strictly at maxTurns=2 model steps");
  assert.ok(seenToolCounts[0]! > 0, "step 0 exposes tools");
  assert.equal(seenToolCounts[1], 0, "final wrap-up step strips exposed tools");
  assert.equal(seenWrapUpReminder[0], false);
  assert.equal(seenWrapUpReminder[1], true);
  assert.match(result.response, /最大轮次预算（2 轮）/u);
});

test("AgentRuntime preserves model final wrap-up text when maxTurns final step answers cleanly", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-max-turns-clean-"));
  const events: SessionEvent[] = [];

  let calls = 0;
  const model = createFakeRuntimeModel(async (callIndex) => {
    calls += 1;
    if (callIndex === 0) {
      return {
        text: "",
        finishReason: "tool-calls",
        toolCalls: [
          {
            id: "tc_max_turns_clean_1",
            name: "Glob",
            input: { pattern: "*.ts" },
          },
        ],
        usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      };
    }
    return {
      text: "Final concise audit report.",
      finishReason: "stop",
      toolCalls: [],
      usage: { inputTokens: 80, outputTokens: 20, totalTokens: 100 },
    };
  });

  const runtime = new AgentRuntime(
    createSessionId("sess_max_turns_2"),
    {
      workingDirectory: directory,
      mode: "yolo",
      modelSelection: { providerId: "test", modelId: "test-max-turns" },
      modelStreaming: "off",
      streamingToolExecution: "off",
      maxTurns: 2,
      taskType: "subagent_child",
      compact: { enabled: false },
      memory: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
      nativeSearchEnhancementsEnabled: false,
    },
    {
      eventStore: {
        append: async (event: SessionEvent) => {
          const stored = { ...event, sequenceNumber: events.length + 1 };
          events.push(stored);
          return stored;
        },
        getEvents: async () => events,
      } as never,
      modelFactory: () => model,
    },
  );
  t.after(async () => {
    await runtime.closeBrowserSession();
    await rm(directory, { recursive: true, force: true });
  });

  const result = await runtime.executeTurn("Audit the repo", undefined, { abortSignal: t.signal });
  assert.equal(calls, 2);
  assert.equal(result.response, "Final concise audit report.");
});
