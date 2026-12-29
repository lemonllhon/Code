import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  CoreErrorType,
  createSessionId,
  getCurrentModelInvocationContext,
  modelMessageContentToText,
  SessionEventType,
  type MessagePart,
  type Model,
  type ModelStreamEvent,
  type ModelTextRequest,
  type ModelTextResult,
  type SessionEvent,
  type SessionStorePort,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";

const prompt = "Remove the scheduled job and report the result.";
const answer = "The scheduled job was removed.";
const reasoning = "fixture-reasoning";
const job = "scheduled-job";
const usage = { inputTokens: 10, outputTokens: 3, totalTokens: 13 };
const thoughtUsage = { inputTokens: 20, outputTokens: 7, reasoningTokens: 7, totalTokens: 27 };
type Scenario = "answer" | "check" | "repeat" | "cancel";

function modelStep(step: number, scenario: Scenario): ModelTextResult {
  if (step === 1 || (step === 3 && scenario === "check")) {
    const tool =
      step === 1 ? { name: "CronDelete", input: { id: job } } : { name: "CronList", input: {} };
    return {
      text: "",
      finishReason: "tool-calls",
      usage,
      toolCalls: [{ id: `call-${step}`, ...tool }],
    };
  }
  if (step === 2 || (step === 3 && scenario === "repeat")) {
    return {
      text: " \n",
      finishReason: "stop",
      reasoningOnlyStop: true,
      reasoning: [{ type: "reasoning", text: reasoning }],
      usage: thoughtUsage,
    };
  }
  // 一旦意外多发请求就返回正文，使重复续写的回归通过次数断言暴露。
  return { text: answer, finishReason: "stop", usage };
}

function fixtureModel(
  next: (request: ModelTextRequest, streaming: boolean) => ModelTextResult,
): Model {
  return {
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
    generateText: async (request: ModelTextRequest) => next(request, false),
    async *streamText(request: ModelTextRequest): AsyncGenerator<ModelStreamEvent> {
      const result = next(request, true);
      yield { type: "start" };
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      for (const block of result.reasoning ?? []) {
        yield { type: "reasoning_start", id: "thought" };
        yield { type: "reasoning_delta", id: "thought", text: block.text };
        yield { type: "reasoning_end", id: "thought" };
      }
      if (result.text) yield { type: "text_delta", text: result.text };
      yield {
        type: "finish",
        finishReason: result.finishReason,
        usage: result.usage,
        ...(result.reasoningOnlyStop ? { reasoningOnlyStop: true } : {}),
      };
    },
  } as unknown as Model;
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  for (const modelStreaming of ["on", "off"] as const)
    for (const scenario of ["answer", "check", "repeat", "cancel"] as const)
      test(`${deliveryKind} streaming=${modelStreaming}: reasoning-only stop after a committed tool, ${scenario}`, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "lcode-reasoning-only-"));
        let runtime: AgentRuntime;
        t.after(async () => {
          try {
            await runtime?.closeBrowserSession();
          } finally {
            await rm(root, { recursive: true, force: true });
          }
        });

        const events: SessionEvent[] = [];
        const cancel = new AbortController();
        const requests: ModelTextRequest[] = [];
        const flags: (boolean | undefined)[] = [];
        const streaming: boolean[] = [];
        const tools: string[] = [];
        const messages: Parameters<SessionStorePort["saveMessage"]>[0][] = [];
        const parts: MessagePart[] = [];
        const model = fixtureModel((request, streamed) => {
          requests.push(request);
          streaming.push(streamed);
          flags.push(getCurrentModelInvocationContext()?.allowReasoningOnlyContinuation);
          return modelStep(requests.length, scenario);
        });
        const sessionStore = {
          createSession: async () => ({}),
          getSession: async () => null,
          readTarget: async () => null,
          messages: async () => [],
          readTodos: async () => [],
          saveMessage: async (message: Parameters<SessionStorePort["saveMessage"]>[0]) => {
            messages.push(message);
          },
          savePart: async (part: MessagePart) => {
            parts.push(part);
          },
          saveParts: async (batch: { parts: MessagePart[] }) => {
            parts.push(...batch.parts);
          },
        } as unknown as SessionStorePort;
        runtime = new AgentRuntime(
          createSessionId(),
          {
            clientMode: deliveryKind,
            deliveryKind,
            workingDirectory: root,
            mode: "yolo",
            taskType: "interactive",
            modelSelection: { providerId: "fixture", modelId: "fixture" },
            compact: { enabled: false },
            memory: { enabled: false },
            mcp: { enabled: false },
            subagents: { enabled: false },
            titleGeneration: { enabled: false },
            modelStreaming,
            toolAllowlist: ["CronDelete", "CronList"],
            nativeSearchEnhancementsEnabled: false,
          },
          {
            modelFactory: () => model,
            sessionStore,
            automationPort: {
              create: async () => assert.fail("unexpected create"),
              update: async () => assert.fail("unexpected update"),
              list: async () => {
                tools.push("list");
                return [];
              },
              delete: async ({ id }) => {
                tools.push(`delete:${id}`);
                return true;
              },
            },
            eventStore: {
              append: async (event: SessionEvent) => {
                const stored = { ...event, sequenceNumber: events.length + 1 };
                events.push(stored);
                // 收到仅思考步骤的结束事件时停止，下一次模型调用必须尚未发出。
                if (
                  scenario === "cancel" &&
                  event.type === SessionEventType.ModelComplete &&
                  requests.length === 2
                )
                  cancel.abort();
                return stored;
              },
              getEvents: async () => events,
            } as never,
          },
        );
        (
          runtime as unknown as { ensureContextInitialized(): Promise<void> }
        ).ensureContextInitialized = async () => {};

        const turn = runtime.executeTurn(prompt, undefined, {
          abortSignal: AbortSignal.any([t.signal, cancel.signal]),
        });
        if (scenario === "cancel") {
          await assert.rejects(turn, { type: CoreErrorType.TurnCancelled });
          assert.equal(requests.length, 2);
          assert.deepEqual(tools, [`delete:${job}`]);
          const terminal = events.filter((e) => e.type === SessionEventType.TurnComplete);
          assert.deepEqual(
            terminal.map((e) => e.payload.resultType),
            ["cancelled"],
          );
          return;
        }
        if (scenario === "repeat") {
          await assert.rejects(turn, (error: unknown) => {
            const { context } = error as { context: Record<string, unknown> };
            assert.equal(context.reason, "empty_model_response");
            assert.equal(context.providerCode, "reasoning_only_response");
            return true;
          });
        } else {
          await turn;
        }
        const count = scenario === "check" ? 4 : 3;
        assert.equal(requests.length, count);
        assert.deepEqual(flags, Array(count).fill(true));
        assert.deepEqual(streaming, Array(count).fill(modelStreaming === "on"));
        assert.deepEqual(tools, [`delete:${job}`, ...(scenario === "check" ? ["list"] : [])]);
        assert.equal(events.filter((e) => e.type === SessionEventType.TurnStarted).length, 1);
        const completed = events.filter((e) => e.type === SessionEventType.TurnComplete);
        const errors = events.filter((e) => e.type === SessionEventType.TurnError);
        assert.equal(errors.length, scenario === "repeat" ? 1 : 0);
        assert.equal(completed.length, scenario === "repeat" ? 0 : 1);

        const steps = events.filter((e) => e.type === SessionEventType.ModelComplete);
        assert.equal(steps.length, count);
        assert.equal(steps[1]!.payload.stopReason, "stop");
        assert.equal(steps[1]!.payload.usage.outputTokens, 7);
        if (scenario === "repeat") {
          assert.equal(steps[2]!.payload.usage.outputTokens, 7);
        } else {
          assert.equal(completed[0]!.payload.response, answer);
          assert.equal(completed[0]!.payload.usage?.reasoningTokens, 7);
          assert.equal(completed[0]!.payload.usage?.modelRequestCount, count);
        }

        // 已经执行过的工具结果仍在原轮，临时提示只给模型，不冒充新用户输入。
        const continuation = requests[2]!.messages;
        assert.equal(
          continuation.filter((m) => m.role === "tool" && m.toolCallId === "call-1").length,
          1,
        );
        const last = continuation.at(-1)!;
        assert.equal(last.role, "user");
        const reminder = modelMessageContentToText(last.content);
        assert.match(reminder, /Continue the original task/);
        assert.match(reminder, /Do not repeat completed actions/);
        assert.ok(!JSON.stringify(requests[1]!.messages).includes(reminder));
        assert.ok(!JSON.stringify([messages, parts, events]).includes(reminder));
        assert.equal(new Set(messages.filter((m) => m.role === "user").map((m) => m.id)).size, 1);
        assert.ok(parts.some((p) => p.type === "reasoning" && p.text === reasoning));
      });
