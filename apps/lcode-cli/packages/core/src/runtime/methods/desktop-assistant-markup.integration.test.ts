import assert from "node:assert/strict";
import test from "node:test";
import {
  SessionEventType,
  type MessagePart,
  type ModelStreamingPayload,
  type ModelTextRequest,
  type ModelTextResult,
} from "@lcode/contracts";
import type { AgentRuntime } from "../agent-runtime.js";
import { checklistStore } from "../todo-interaction.test-support.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

const first = [
  " \n<",
  "｜｜D",
  "SM",
  "L｜",
  "｜ calls>",
  '<｜｜DSML｜｜ invoke name="mcp__node_repl__js">',
  "setupComputerUseRuntime(fixtureOnlyPayload)",
  "</｜｜DSML｜｜ invoke></｜｜DSML｜｜ calls>",
];
const second = [
  "<｜",
  'DSML｜ calls><｜DSML｜ invoke name="mcp__node_repl__js">',
  "setupComputerUseRuntime(fixtureOnlyPayload)",
  "</｜DSML｜ invoke></｜DSML｜ calls>",
];
const correction = "Your previous response emitted raw tool-call markup";
const restriction = "All tools are disabled in this turn.";
const answer = "示例面板上共有三个组件。";
const safePrefix = "已知面板包含三个组件。";
const cases = [
  { name: "clean retry", retry: [answer], expected: answer },
  { name: "mixed first", prefix: "根据已有资料，", retry: [answer], expected: answer },
  {
    name: "repeat",
    retry: second,
    expected:
      "本轮未启用工具权限，模型尝试输出工具调用代码已被拦截。如需重新查看屏幕或执行桌面操作，请直接说出具体操作指令。",
  },
  {
    name: "repeat XML",
    english: true,
    retry: [
      "<fun",
      "ction_calls>",
      '<invoke name="fixture">fixtureOnlyPayload</invoke></function_calls>',
    ],
    expected:
      "Tools are disabled in this turn, so raw tool-call markup from the model was blocked. Please state the specific desktop action or check you want to run.",
  },
  {
    name: "mixed retry",
    retry: [safePrefix + "\n<", ...second.join("").slice(1)],
    expected: safePrefix,
  },
];

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  for (const modelStreaming of ["on", "off"] as const)
    for (const scenario of cases)
      test(`${deliveryKind}/${modelStreaming}: raw tool markup, ${scenario.name}`, async (t) => {
        const persisted: unknown[] = [];
        const parts: MessagePart[] = [];
        const removed: string[] = [];
        const { runtime, model, storedEvents } = createMockRuntime(
          {
            clientMode: deliveryKind,
            deliveryKind,
            capabilityExposure: "full",
            mode: "yolo",
            modelStreaming,
            toolAllowlist: ["Read", "Write", "Agent"],
          },
          undefined,
          undefined,
          {
            sessionStore: {
              ...checklistStore([], parts, persisted),
              removeMessage: async ({ messageID }) => {
                removed.push(messageID);
              },
            },
          },
        );
        t.after(() =>
          (
            runtime as typeof runtime & Pick<AgentRuntime, "closeBrowserSession">
          ).closeBrowserSession(),
        );
        const live: ModelStreamingPayload[] = [];
        runtime.eventSinks.add({
          onSessionEvent: (event) => {
            if (event.type === SessionEventType.ModelStreaming)
              live.push(event.payload as ModelStreamingPayload);
          },
        });
        const requests: ModelTextRequest[] = [];
        function next(request: ModelTextRequest): string[] {
          requests.push(request);
          if (requests.length === 1) return scenario.prefix ? [scenario.prefix, ...first] : first;
          if (requests.length === 2) return scenario.retry;
          // 意外多请求时返回正文，避免回归导致无限测试循环。
          return ["Extra model call."];
        }
        const usage = { inputTokens: 10, outputTokens: 7, totalTokens: 17 };
        model.generateText = async (request) => ({
          text: next(request).join(""),
          finishReason: "stop",
          usage,
        });
        model.streamText = async function* (request) {
          const chunks = next(request);
          yield { type: "text_start", id: "fixture" };
          for (const text of chunks) yield { type: "text_delta", text, id: "fixture" };
          yield { type: "text_end", id: "fixture" };
          yield { type: "finish", finishReason: "stop", usage };
        };
        const prompt = scenario.english
          ? "How many widgets are on the sample dashboard?"
          : "示例面板有几个组件？";
        const result = await runtime.executeTurn(prompt, undefined, {
          toolDisallowlist: ["*"],
          abortSignal: t.signal,
        });
        const deltas = live
          .filter((payload) => payload.kind === "text_delta")
          .map((payload) => payload.delta)
          .join("");
        // 逐帧检查会漏掉被拆分的开标签；合并后连首个可疑尖括号也不能出现。
        assert.doesNotMatch(deltas, /<|fixtureOnlyPayload|setupComputerUseRuntime/);
        assert.equal(requests.length, 2);
        assert.equal(result.response, scenario.expected);
        if (modelStreaming === "on" && scenario.name === "clean retry")
          assert.equal(deltas, answer);
        assert.deepEqual(
          requests.map((request) => request.tools ?? []),
          [[], []],
        );
        const original = JSON.stringify(requests[0]!.messages);
        const retry = JSON.stringify(requests[1]!.messages);
        assert.ok(!original.includes(correction));
        assert.equal(retry.split(correction).length, 2);
        assert.equal(retry.split(restriction).length, 2);
        assert.doesNotMatch(retry, /fixtureOnlyPayload/);
        assert.equal(removed.length, 1);
        if (!scenario.prefix) {
          assert.ok(
            !live.some(
              (part) => part.assistantMessageId === removed[0] && part.kind?.startsWith("text_"),
            ),
            "a blocked markup-only step must not open a visible text block",
          );
        }
        assert.ok(parts.some((part) => part.type === "text" && part.text === scenario.expected));
        const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
        assert.deepEqual(
          entries.flatMap((entry) =>
            entry.kind !== "attachment" && entry.message.role === "assistant"
              ? [entry.message.content]
              : [],
          ),
          [scenario.expected],
        );
        const clean = JSON.stringify([live, storedEvents, persisted, entries]);
        assert.doesNotMatch(
          clean,
          /DSML|function_calls|fixtureOnlyPayload|setupComputerUseRuntime/,
        );
        assert.ok(!clean.includes(correction) && !clean.includes(restriction));
        assert.ok(!storedEvents.some((event) => event.type === SessionEventType.ToolCallStarted));
        const completed = storedEvents.filter(
          (event) => event.type === SessionEventType.TurnComplete,
        );
        assert.equal(
          storedEvents.filter((event) => event.type === SessionEventType.TurnStarted).length,
          1,
        );
        assert.deepEqual(
          completed.map((event) => event.payload.response),
          [scenario.expected],
        );
        assert.equal(completed[0]!.payload.usage?.outputTokens, 14);
        assert.equal(completed[0]!.payload.usage?.modelRequestCount, 2);
      });

for (const modelStreaming of ["on", "off"] as const) {
  test(`streaming=${modelStreaming}: dispatch a real authorized tool call alongside markup once without correction`, async (t) => {
    let calls = 0;
    const { runtime, model } = createMockRuntime(
      { mode: "yolo", modelStreaming, toolAllowlist: ["CronList"] },
      undefined,
      undefined,
      {
        automationPort: {
          list: async () => {
            calls++;
            return [];
          },
          create: async () => assert.fail("unexpected create"),
          delete: async () => assert.fail("unexpected delete"),
          update: async () => assert.fail("unexpected update"),
        },
      },
    );
    t.after(() =>
      (runtime as typeof runtime & Pick<AgentRuntime, "closeBrowserSession">).closeBrowserSession(),
    );
    const requests: ModelTextRequest[] = [];
    function respond(request: ModelTextRequest): ModelTextResult {
      requests.push(request);
      if (requests.length > 1)
        return { text: "No scheduled jobs.", finishReason: "stop", usage: {} };
      return {
        text: '<function_calls><invoke name="CronList"></invoke></function_calls>',
        finishReason: "tool-calls",
        toolCalls: [{ id: "fixture-list", name: "CronList", input: {} }],
        usage: {},
      };
    }
    model.generateText = async (request) => respond(request);
    model.streamText = async function* (request) {
      const result = respond(request);
      yield { type: "text_delta", text: result.text };
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
    };
    const result = await runtime.executeTurn("List scheduled jobs.");
    assert.equal(result.response, "No scheduled jobs.");
    assert.equal(calls, 1);
    assert.equal(requests.length, 2);
    assert.ok(!JSON.stringify(requests[1]!.messages).includes(correction));
  });
}
