import assert from "node:assert/strict";
import test from "node:test";
import { APICallError, streamText } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import {
  createModelId,
  createModelProviderId,
  ModelErrorCode,
  ModelFailureReason,
  ModelRetryBudget,
  type ModelNetworkStatusEvent,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import { classifyModelFailure, inspectProviderFailure } from "./failure-classifier.js";
import { createProviderBusinessErrorFetch, ProviderBusinessError } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import type {
  AiSdkModelRuntime,
  AiSdkModelTextRequest,
  ResolvedAiSdkModel,
} from "./runner-runtime.js";
import { inspectWorkflowModelFailure } from "./workflow-model-failure-policy.js";

const code = "OAUTH_AGY_EMPTY_RESPONSE";
const message = "Fixture model ended without content.";
const sdkError = { type: code, message };
const body = { error: { ...sdkError, code } };
const http = {
  message: "Bad Gateway",
  url: "https://fixture.invalid",
  requestBodyValues: {},
  statusCode: 502,
};
const resolved = {
  model: {},
  providerId: createModelProviderId("oauth:antigravity-cli"),
  modelId: createModelId("fixture"),
  providerKind: "anthropic",
  properties: {
    contextWindow: 128000,
    inputFormat: { text: true },
    outputFormat: { text: true },
    supportsToolCall: true,
  },
} as unknown as ResolvedAiSdkModel;

for (const wrapped of [false, true]) {
  test(`real Anthropic SDK and Runner recover from an empty SSE response (business fetch=${wrapped})`, async () => {
    let calls = 0;
    const send = async () => {
      const frames = [
        {
          type: "message_start",
          message: {
            id: "fixture",
            type: "message",
            role: "assistant",
            model: "fixture",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
        ...(++calls === 1
          ? [{ type: "error", error: { ...sdkError, code, status: 502 } }]
          : [
              { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "recovered" },
              },
              { type: "content_block_stop", index: 0 },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 1 },
              },
              { type: "message_stop" },
            ]),
      ];
      return new Response(
        frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    };
    const fetch = wrapped
      ? createProviderBusinessErrorFetch({
          providerId: "oauth:antigravity-cli",
          providerKind: "anthropic",
          fetch: send,
        })
      : send;
    const model = createAnthropic({ apiKey: "fixture", baseURL: "https://fixture.invalid", fetch })(
      "fixture",
    );
    const actual = { ...resolved, model };
    const statuses: ModelNetworkStatusEvent[] = [];
    const result = runStreamText({
      env: {},
      modelIoFullRetentionEnabled: false,
      request: {
        messages: [{ role: "user", content: "fixture" }],
        statusSink: {
          publish(event) {
            statuses.push(event);
          },
        },
      },
      resolveModel: () => actual,
      resolved: actual,
      retry: { maxAttempts: 3, backoffFactor: 1, jitter: false, baseDelayMs: 0, maxDelayMs: 0 },
      runtime: {
        streamText: (options) => streamText({ ...options, onError: () => undefined }),
        generateText: async () => {
          throw new Error("unexpected non-stream request");
        },
      },
      streamIdleTimeoutMs: 5000,
    });
    let text = "";
    for await (const event of result) if (event.type === "text_delta") text += event.text;
    assert.equal(calls, 2);
    assert.equal(text, "recovered");
    assert.deepEqual(
      statuses.filter((s) => s.type === "model_request_failed").map((s) => s.providerErrorCode),
      [code],
    );
  });
}

test("agy empty code survives Anthropic SSE type-only errors, SDK data and HTTP bodies", () => {
  for (const error of [
    sdkError,
    new APICallError({ ...http, data: body }),
    new APICallError({ ...http, responseBody: JSON.stringify(body) }),
    new ProviderBusinessError({
      providerId: resolved.providerId,
      providerKind: "anthropic",
      providerCode: code,
      providerMessage: message,
      statusCode: 502,
    }),
  ]) {
    const failure = classifyModelFailure(error);
    assert.equal(failure.code, ModelErrorCode.InvalidModelResponse);
    assert.equal(failure.reason, ModelFailureReason.ServerError);
    assert.equal(failure.retryable, true);
    assert.equal(failure.message, message);
    assert.equal(inspectProviderFailure(error).providerErrorCode, code);
  }
});

test("matching empty reply words never promote generic errors, gateway failures or uncertain tool delivery", () => {
  const words =
    "agy bridge: the model ended its reply with no text and no tool call; send the request again, or try another model";
  assert.equal(classifyModelFailure({ type: "api_error", message: words }).retryable, false);
  assert.equal(
    classifyModelFailure(new APICallError({ ...http, message: words })).code,
    ModelErrorCode.ModelRequestFailed,
  );
  assert.equal(
    classifyModelFailure({ type: "tool_ack_unconfirmed_transport", message: words }).retryable,
    false,
  );
});

type ResponseKind = "bridge" | "empty" | "ok" | "text" | "reasoning" | "tool" | "cancel" | "throw";
function fixture(
  mode: "generate" | "stream",
  steps: ResponseKind[],
  options: Partial<AiSdkModelTextRequest> = {},
) {
  const statuses: ModelNetworkStatusEvent[] = [];
  const events: ModelStreamEvent[] = [];
  const controller = new AbortController();
  let calls = 0;
  // 额外调用总能收到成功响应。即使工作流的上限失效，测试也会在明确的调用次数断言处失败。
  const next = () => steps[calls++] ?? "ok";
  const runtime: AiSdkModelRuntime = {
    async generateText() {
      const kind = next();
      if (kind === "cancel") controller.abort();
      if (kind === "bridge" || kind === "cancel") throw new APICallError({ ...http, data: body });
      return {
        text: kind === "empty" ? "" : "answer",
        finishReason: kind === "empty" ? "unknown" : "stop",
        totalUsage: {},
        usage: {},
      } as unknown as Awaited<ReturnType<AiSdkModelRuntime["generateText"]>>;
    },
    streamText() {
      const kind = next();
      return {
        fullStream: {
          async *[Symbol.asyncIterator]() {
            yield { type: "start" };
            if (kind === "empty") {
              yield { type: "finish", finishReason: "unknown", usage: {} };
              return;
            }
            if (kind === "ok") {
              yield { type: "text-delta", id: "t", text: "answer" };
              yield { type: "finish", finishReason: "stop", usage: {} };
              return;
            }
            if (kind === "text") yield { type: "text-delta", id: "t", text: "partial" };
            if (kind === "reasoning") yield { type: "reasoning-delta", id: "r", text: "visible" };
            if (kind === "tool")
              yield {
                type: "tool-call",
                toolCallId: "one",
                toolName: "Read",
                input: { path: "file.ts" },
              };
            if (kind === "throw") throw new APICallError({ ...http, data: body });
            if (kind === "cancel") controller.abort();
            yield { type: "error", error: sdkError };
          },
        },
      } as unknown as ReturnType<AiSdkModelRuntime["streamText"]>;
    },
  };
  const request: AiSdkModelTextRequest = {
    messages: [{ role: "user", content: "hello" }],
    statusSink: {
      publish(event) {
        statuses.push(event);
      },
    },
    abortSignal: controller.signal,
    ...options,
  };
  const input = {
    env: {},
    modelIoFullRetentionEnabled: false,
    request,
    resolveModel: () => resolved,
    resolved,
    retry: { maxAttempts: 5, backoffFactor: 1, jitter: false, baseDelayMs: 0, maxDelayMs: 0 },
    runtime,
    streamIdleTimeoutMs: 1000,
  };
  async function run() {
    if (mode === "generate") return (await runGenerateText(input)).text;
    for await (const event of runStreamText(input)) events.push(event);
    return events.map((event) => (event.type === "text_delta" ? event.text : "")).join("");
  }
  return { run, calls: () => calls, events, statuses };
}

for (const mode of ["generate", "stream"] as const) {
  test(mode + " recovers an agy empty response in the same bounded request", async () => {
    const admissions: string[] = [];
    const f = fixture(mode, ["bridge", "ok"], {
      modelRequestAdmission: {
        async acquire() {
          admissions.push("admit");
          return {
            publish() {},
            release() {
              admissions.push("release");
            },
          };
        },
      },
    });
    assert.equal(await f.run(), "answer");
    assert.equal(f.calls(), 2);
    assert.deepEqual(admissions, ["admit", "release", "admit", "release"]);
    if (mode === "stream")
      assert.deepEqual(
        f.events.map((e) => e.type),
        ["start", "text_delta", "finish"],
      );
    assert.equal(f.statuses.filter((s) => s.type === "model_retry_scheduled").length, 1);
    const failed = f.statuses.find((s) => s.type === "model_request_failed");
    assert.equal(failed?.reason, ModelFailureReason.ServerError);
    assert.equal(failed?.providerErrorCode, code);
    assert.equal(failed?.retryable, true);
  });
  for (const budget of [undefined, ModelRetryBudget.Unbounded]) {
    for (const pair of [
      ["bridge", "bridge"],
      ["bridge", "empty"],
      ["empty", "bridge"],
    ] as const) {
      test(
        [mode, budget ?? "normal", ...pair, "share one empty-response retry"].join(" "),
        async () => {
          const f = fixture(mode, [...pair], { modelRetryBudget: budget });
          await assert.rejects(f.run(), (error: unknown) => {
            assert.ok(error instanceof AiSdkModelAdapterError);
            assert.equal(error.code, ModelErrorCode.InvalidModelResponse);
            assert.equal(error.context?.retryBudgetExhausted, true);
            if (pair[1] === "bridge") assert.equal(error.context?.providerCode, code);
            assert.deepEqual(inspectWorkflowModelFailure(error)?.policy, {
              decision: "stop",
              kind: "other",
            });
            return true;
          });
          assert.equal(f.calls(), 2);
          assert.deepEqual(f.events, []);
        },
      );
    }
  }
  for (const modelRetryBudget of [ModelRetryBudget.SingleAttempt, { maxAttempts: 1 }] as const) {
    test(mode + " respects the agy retry cap " + JSON.stringify(modelRetryBudget), async () => {
      const f = fixture(mode, ["bridge"], { modelRetryBudget });
      await assert.rejects(f.run(), (error: unknown) => {
        assert.ok(error instanceof AiSdkModelAdapterError);
        assert.equal(error.context?.retryBudgetExhausted, true);
        assert.equal(error.context?.providerCode, code);
        return true;
      });
      assert.equal(f.calls(), 1);
      assert.ok(!f.statuses.some((s) => s.type === "model_retry_scheduled"));
    });
  }
  test(mode + " preserves cancellation instead of retrying an agy empty response", async () => {
    const f = fixture(mode, ["cancel"]);
    await assert.rejects(f.run());
    assert.equal(f.calls(), 1);
    assert.equal(
      f.statuses.find((s) => s.type === "model_request_failed")?.reason,
      ModelFailureReason.Cancelled,
    );
    assert.ok(!f.statuses.some((s) => s.type === "model_retry_scheduled"));
  });
}

test("an agy bridge HTTP throw during stream setup also uses the one-retry budget", async () => {
  const f = fixture("stream", ["throw", "throw"]);
  await assert.rejects(
    f.run(),
    (error: unknown) =>
      error instanceof AiSdkModelAdapterError && error.context?.retryBudgetExhausted === true,
  );
  assert.equal(f.calls(), 2);
});
for (const [step, event] of [
  ["text", "text_delta"],
  ["reasoning", "reasoning_delta"],
  ["tool", "tool_call"],
] as const) {
  test("agy does not replay after committed " + step, async () => {
    const f = fixture("stream", [step]);
    await assert.rejects(
      f.run(),
      (error: unknown) =>
        error instanceof AiSdkModelAdapterError && error.context?.providerCode === code,
    );
    assert.equal(f.calls(), 1);
    assert.equal(f.events.filter((e) => e.type === event).length, 1);
  });
}
test("compact requests do not replay agy SSE errors", async () => {
  const f = fixture("stream", ["bridge"], { preserveProviderStreamBoundaries: true });
  await assert.rejects(f.run());
  assert.equal(f.calls(), 1);
});
