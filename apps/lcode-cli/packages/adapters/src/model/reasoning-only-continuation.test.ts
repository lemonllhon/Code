import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  createModelId,
  createModelProviderId,
  ModelErrorCode,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import {
  defaultRuntime,
  type AiSdkModelRuntime,
  type ResolvedAiSdkModel,
} from "./runner-runtime.js";

const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 };
const thought = { type: "reasoning", text: "checking" };
const delta = { type: "reasoning-delta", id: "r", text: thought.text };
const finish = { type: "finish", finishReason: "stop", rawFinishReason: "stop", totalUsage: usage };
const generated = { ...finish, text: "\n", reasoning: [thought] };
const serverToolUse = { raw: { server_tool_use: { web_fetch_requests: 1 } } };
const retry = { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false };

function fixture(
  options: {
    stream?: unknown[][];
    generated?: unknown[];
    optedOut?: boolean;
    model?: unknown;
    collectSse?: boolean;
  } = {},
) {
  const resolved = {
    model: options.model ?? {},
    modelId: createModelId("deepseek-v4.1-flash"),
    providerId: createModelProviderId("oauth:workbuddy"),
    providerKind: "openai-compatible",
    generateTextTransport: options.collectSse ? "sse" : undefined,
    properties: {
      contextWindow: 128000,
      inputFormat: { text: true },
      outputFormat: { text: true },
      supportsToolCall: true,
    },
  } as unknown as ResolvedAiSdkModel;
  let calls = 0;
  const runtime = options.model
    ? defaultRuntime
    : ({
        async generateText() {
          calls++;
          return options.generated?.[calls - 1] ?? generated;
        },
        streamText() {
          calls++;
          const parts = options.stream?.[calls - 1] ?? [delta, finish];
          return {
            fullStream: (async function* () {
              yield { type: "start" };
              yield* parts;
            })(),
          };
        },
      } as unknown as AiSdkModelRuntime);
  const controller = new AbortController();
  const input = {
    env: {},
    modelIoFullRetentionEnabled: false,
    resolved,
    resolveModel: () => resolved,
    runtime,
    retry,
    request: {
      messages: [{ role: "user" as const, content: "fixture" }],
      allowReasoningOnlyContinuation: !options.optedOut,
      abortSignal: controller.signal,
    },
  };
  const events: ModelStreamEvent[] = [];
  const stream = async () => {
    for await (const event of runStreamText({ ...input, streamIdleTimeoutMs: 1000 }))
      events.push(event);
    return events.filter((event) => event.type === "finish");
  };
  return { calls: () => calls, events, stream, generate: () => runGenerateText(input), controller };
}

test("WorkBuddy-compatible SSE preserves reasoning and usage and hands the original finish off once", async () => {
  let calls = 0;
  let wire = "";
  const model = createOpenAICompatible({
    name: "fixture",
    baseURL: "https://fixture.invalid",
    fetch: async (_url, init) => {
      calls++;
      wire = String(init?.body);
      const frames = [
        {
          choices: [
            {
              index: 0,
              delta: { reasoning_content: "checking", tool_calls: [] },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: { content: "\n" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
      ];
      return new Response(
        frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  }).chatModel("deepseek-v4.1-flash");
  const f = fixture({ model });
  const finishes = await f.stream();
  assert.equal(calls, 1);
  assert.doesNotMatch(wire, /allowReasoningOnlyContinuation/);
  assert.equal(finishes.length, 1);
  assert.equal(finishes[0]?.reasoningOnlyStop, true);
  assert.equal(finishes[0]?.finishReason, "stop");
  assert.equal(finishes[0]?.providerMetadata?.rawFinishReason, "stop");
  assert.equal(finishes[0]?.usage.totalTokens, 18);
  assert.equal(f.events.filter((event) => event.type === "reasoning_delta").length, 1);
});

test("generate hands off a reasoning-only result without consuming a retry", async () => {
  const f = fixture();
  const result = await f.generate();
  assert.equal(f.calls(), 1);
  assert.equal(result.reasoningOnlyStop, true);
  assert.equal(result.reasoning?.[0]?.text, thought.text);
  assert.equal(result.usage.totalTokens, 18);
  assert.equal(result.finishReason, "stop");
  assert.equal(result.providerMetadata?.rawFinishReason, "stop");
});

for (const mode of ["generate", "stream"] as const) {
  test(
    mode + ": after one zero-output retry, a reasoning-only stop may not extend the budget",
    async () => {
      const blank = { type: "finish", finishReason: "other", totalUsage: {} };
      const f = fixture({ stream: [[blank]], generated: [{ ...blank, text: "" }] });
      await assert.rejects(f[mode](), { code: ModelErrorCode.InvalidModelResponse });
      assert.equal(f.calls(), 2);
      assert.ok(!f.events.some((event) => event.type === "finish"));
    },
  );

  test(mode + ": opt-out keeps previous limits and does not report missing usage", async () => {
    const f = fixture({ optedOut: true });
    await assert.rejects(f[mode](), (error: Error) => {
      assert.match(error.message, /reasoning/i);
      assert.doesNotMatch(error.message, /no usage/i);
      return true;
    });
    assert.equal(f.calls(), mode === "stream" ? 1 : 2);
  });
}

test("stream must not repeat or hand off a provider tool, a partial call, or a server tool charge", async () => {
  for (const evidence of [
    { type: "tool-input-start", toolName: "Read", id: "t" },
    {
      type: "tool-result",
      toolName: "Search",
      toolCallId: "t",
      providerExecuted: true,
      output: {},
    },
    { type: "finish-step", usage: serverToolUse },
  ]) {
    const f = fixture({ stream: [[delta, evidence, finish]] });
    await assert.rejects(f.stream(), { code: ModelErrorCode.InvalidModelResponse });
    assert.equal(f.calls(), 1);
    assert.ok(!f.events.some((event) => event.type === "finish"));
  }
});

test("an aggregated finish must not mask server tool usage in the original step", async () => {
  const f = fixture({ stream: [[delta, { ...finish, usage: serverToolUse }]] });
  await assert.rejects(f.stream(), { code: ModelErrorCode.InvalidModelResponse });
  assert.equal(f.calls(), 1);
  const g = fixture({ generated: [{ ...generated, steps: [{ usage: serverToolUse }] }] });
  await assert.rejects(g.generate(), { code: ModelErrorCode.InvalidModelResponse });
  assert.equal(g.calls(), 1);
});

test("generate must not repeat or hand off tool evidence, even without a corresponding call", async () => {
  for (const evidence of [
    { toolResults: [{ toolName: "Search", toolCallId: "t", providerExecuted: true, output: {} }] },
    { usage: serverToolUse },
    { usage: { raw: { server_tool_use: { web_search_requests: "1" } } } },
    { content: [{ type: "tool-error", toolCallId: "t" }] },
  ]) {
    const f = fixture({ generated: [{ ...generated, ...evidence }] });
    await assert.rejects(f.generate(), { code: ModelErrorCode.InvalidModelResponse });
    assert.equal(f.calls(), 1);
  }
});

test("explicit refusal, truncation, normal answers and tool calls never opt into continuation", async () => {
  for (const change of [
    { rawFinishReason: "content_filter" },
    { rawFinishReason: "max_tokens" },
    { finishReason: "length" },
  ]) {
    const f = fixture({ generated: [{ ...generated, ...change }] });
    assert.equal((await f.generate()).reasoningOnlyStop, undefined);
    assert.equal(f.calls(), 1);
    const g = fixture({ stream: [[delta, { ...finish, ...change }]] });
    assert.equal((await g.stream())[0]?.reasoningOnlyStop, undefined);
    assert.equal(g.calls(), 1);
  }
  const call = {
    type: "tool-call",
    toolName: "Read",
    toolCallId: "t",
    input: { file_path: "fixture" },
  };
  const f = fixture({ generated: [{ ...generated, toolCalls: [call] }] });
  assert.equal((await f.generate()).reasoningOnlyStop, undefined);
  const g = fixture({ stream: [[delta, call, finish]] });
  assert.equal((await g.stream())[0]?.reasoningOnlyStop, undefined);
  const h = fixture({ stream: [[delta, { type: "text-delta", text: "OK" }, finish]] });
  assert.equal((await h.stream())[0]?.reasoningOnlyStop, undefined);
});

test("unexpected stop details cannot be treated as a normal stop or trigger a retry", async () => {
  for (const rawFinishReason of ["blocked", "tool_calls", "unknown", { reason: "stop" }]) {
    const f = fixture({ generated: [{ ...generated, rawFinishReason }] });
    const g = fixture({ stream: [[delta, { ...finish, rawFinishReason }]] });
    await assert.rejects(f.generate(), { code: ModelErrorCode.InvalidModelResponse });
    await assert.rejects(g.stream(), { code: ModelErrorCode.InvalidModelResponse });
    assert.equal(f.calls(), 1);
    assert.equal(g.calls(), 1);
  }
});

test("a later stream error or malformed duplicate finish cannot be superseded by a held stop", async () => {
  for (const late of [finish, { type: "error", error: new Error("fixture") }]) {
    const f = fixture({ stream: [[delta, finish, late]] });
    await assert.rejects(f.stream());
    assert.ok(!f.events.some((event) => event.type === "finish"));
    assert.equal(f.calls(), 1);
  }
});

test("generate over SSE must retain evidence of input fragments discarded by SDK aggregation", async () => {
  let calls = 0;
  const model = {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    async doStream() {
      calls++;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "reasoning-start", id: "r" });
            controller.enqueue({ type: "reasoning-delta", id: "r", delta: "checking" });
            controller.enqueue({ type: "reasoning-end", id: "r" });
            controller.enqueue({ type: "tool-input-start", id: "x", toolName: "Read" });
            controller.enqueue({ type: "tool-input-delta", id: "x", delta: "{" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 11 },
                outputTokens: { total: 7 },
              },
            });
            controller.close();
          },
        }),
      };
    },
  };
  await assert.rejects(fixture({ model, collectSse: true }).generate(), {
    code: ModelErrorCode.InvalidModelResponse,
  });
  assert.equal(calls, 1);
});

test("explicit business failure takes precedence over a reasoning-only stop", async () => {
  const rawFinishReason = "provider_success_false";
  const f = fixture({ generated: [{ ...generated, rawFinishReason }] });
  const g = fixture({ stream: [[delta, { ...finish, rawFinishReason }]] });
  for (const run of [f.generate, g.stream]) {
    await assert.rejects(run(), (error: Error) => {
      assert.doesNotMatch(error.message, /after reasoning/);
      return true;
    });
  }
  assert.ok(!g.events.some((event) => event.type === "finish"));
});

test("cancellation before dispatch sends no continuation or physical request", async () => {
  for (const mode of ["generate", "stream"] as const) {
    const f = fixture();
    f.controller.abort();
    await assert.rejects(f[mode]());
    assert.equal(f.calls(), 0);
    assert.deepEqual(f.events, []);
  }
});
