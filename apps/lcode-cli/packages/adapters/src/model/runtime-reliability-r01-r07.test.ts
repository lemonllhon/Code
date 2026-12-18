import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import {
  ModelErrorCode,
  ModelFailureReason,
  ModelProtocolError,
  createModelId,
  createModelProviderId,
  type ModelInputMessage,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { estimatePromptTokensConservative } from "@lcode/shared";
import { isRetrySafePreludeStreamEvent } from "./stream-retry-boundary.js";
import { isReasoningOnlyStopCompletion } from "./runner-diagnostics.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import type { AiSdkModelRuntime, ResolvedAiSdkModel } from "./runner-runtime.js";
import { normalizeModelToolInput, repairToolInputJson } from "./tool-input-normalization.js";
import { StreamingToolCallAssembler } from "./streaming-tool-call-assembler.js";
import { TOOL_ARGS_BLANK_LOOP_LIMIT } from "./streaming-tool-loop-guard.js";
import {
  isForeignEncryptedReasoningRejection,
  repairReasoningHistoryAfterSignatureRejection,
} from "./reasoning-history-normalization.js";
import { classifyModelFailure, reclassifyGenericContextOverflow400 } from "./failure-classifier.js";
import { isContextExceededFailure, parseRetryAfterMs } from "./failure-inspection.js";
import { applyProviderRequestCompat } from "./provider-request-compat.js";

function mockResolved(overrides: Partial<ResolvedAiSdkModel> = {}): ResolvedAiSdkModel {
  return {
    model: {},
    modelId: createModelId("fixture-model"),
    providerId: createModelProviderId("fixture-provider"),
    providerKind: "openai-compatible",
    properties: {
      contextWindow: 128_000,
      inputFormat: {
        supportsText: true,
        supportsImage: false,
        supportsAudio: false,
        supportsVideo: false,
        supportsPdf: false,
      },
      outputFormat: { supportsText: true },
      requiresMfjsToolSchema: false,
      supportsJsonSchemaOutput: false,
      supportsMidConversationSystem: true,
      supportsNativeWebSearch: false,
      supportsToolCall: true,
    },
    ...overrides,
  } as unknown as ResolvedAiSdkModel;
}

const zeroRetry = {
  maxAttempts: 3,
  baseDelayMs: 0,
  maxDelayMs: 0,
  backoffFactor: 1,
  jitter: false,
};

test("R01 whitespace-only text_delta stays in retry-safe prelude and reasoning-only stop retries or fails cleanly", async () => {
  assert.equal(isRetrySafePreludeStreamEvent({ type: "text_delta", text: "" }), true);
  assert.equal(isRetrySafePreludeStreamEvent({ type: "text_delta", text: " \n\t " }), true);
  assert.equal(isRetrySafePreludeStreamEvent({ type: "text_delta", text: "ok" }), false);

  assert.equal(
    isReasoningOnlyStopCompletion({
      finishReason: "stop",
      reasoningLength: 42,
      nonWhitespaceTextLength: 0,
      toolCallCount: 0,
    }),
    true,
  );
  // length / content-filter / refusal / sensitive must NOT trigger reasoning-only stop recovery
  for (const finishReason of ["length", "content-filter", "refusal"]) {
    assert.equal(
      isReasoningOnlyStopCompletion({
        finishReason,
        reasoningLength: 42,
        nonWhitespaceTextLength: 0,
        toolCallCount: 0,
      }),
      false,
    );
  }
  assert.equal(
    isReasoningOnlyStopCompletion({
      finishReason: "stop",
      rawFinishReason: "sensitive",
      reasoningLength: 42,
      nonWhitespaceTextLength: 0,
      toolCallCount: 0,
    }),
    false,
  );

  // generateText: reasoning-only + whitespace stop retries once and succeeds when second attempt answers
  let genCalls = 0;
  const resolved = mockResolved();
  const genResult = await runGenerateText({
    env: {},
    modelIoFullRetentionEnabled: false,
    request: { messages: [{ role: "user", content: "hi" }] },
    resolved,
    resolveModel: () => resolved,
    retry: zeroRetry,
    runtime: {
      async generateText() {
        genCalls++;
        if (genCalls === 1) {
          return {
            text: "   \n",
            reasoning: [{ type: "reasoning", text: "Let me call a tool." }],
            finishReason: "stop",
            totalUsage: { outputTokens: 20, reasoningTokens: 20 },
          };
        }
        return { text: "Done!", finishReason: "stop", totalUsage: { outputTokens: 5 } };
      },
      streamText() {
        throw new Error("unused");
      },
    } as unknown as AiSdkModelRuntime,
  });
  assert.equal(genCalls, 2);
  assert.equal(genResult.text, "Done!");

  // streamText: reasoning already streamed visibly followed by stop + whitespace fails cleanly instead of returning fake 200 finish
  let streamCalls = 0;
  const events: ModelStreamEvent[] = [];
  await assert.rejects(async () => {
    for await (const ev of runStreamText({
      env: {},
      modelIoFullRetentionEnabled: false,
      request: { messages: [{ role: "user", content: "hi" }] },
      resolved,
      resolveModel: () => resolved,
      retry: zeroRetry,
      streamIdleTimeoutMs: 1000,
      runtime: {
        async generateText() {
          throw new Error("unused");
        },
        streamText() {
          streamCalls++;
          return {
            fullStream: (async function* () {
              yield { type: "start" };
              yield { type: "reasoning-delta", id: "r1", text: "Let me read the file." };
              yield { type: "text-delta", id: "t1", text: "\n  " };
              yield { type: "finish", finishReason: "stop", totalUsage: { outputTokens: 15 } };
            })(),
          };
        },
      } as unknown as AiSdkModelRuntime,
    })) {
      events.push(ev);
    }
  }, (err: unknown) => {
    assert.equal((err as { code?: string }).code, ModelErrorCode.InvalidModelResponse);
    return true;
  });
  assert.equal(streamCalls, 1, "must not duplicate already-visible reasoning stream");
  assert.equal(
    events.some((e) => e.type === "finish"),
    false,
    "deceptive finish must not leak to UI",
  );
});

test("R02 conservative tool JSON repair fixes common model syntax glitches while rejecting truncated/ambiguous JSON", () => {
  const opts = { source: "streamText" as const, toolName: "Glob" };
  assert.deepEqual(normalizeModelToolInput('{"pattern":**/*fd86512e*}', opts), {
    input: { pattern: "**/*fd86512e*" },
  });
  assert.deepEqual(normalizeModelToolInput('{path: D:\\Work\\app, count: 3, ok: true,}', opts), {
    input: { path: "D:\\Work\\app", count: 3, ok: true },
  });
  assert.deepEqual(normalizeModelToolInput('{"path":"D:\\Work\\app.ts"}', opts), {
    input: { path: "D:\\Work\\app.ts" },
  });
  // Truncated / non-object inputs MUST remain invalid_json (never invented)
  assert.equal(repairToolInputJson('{"path":"unterminated'), undefined);
  assert.equal(
    normalizeModelToolInput('{"path":"unterminated', opts).inputError?.code,
    "invalid_json",
  );

  // Concurrent interleaved streaming tool calls stay isolated by id without slot collision
  const assembler = new StreamingToolCallAssembler();
  const out: ModelStreamEvent[] = [];
  for (const ev of [
    { type: "tool_input_start", id: "tc-a", toolName: "Read" },
    { type: "tool_input_start", id: "tc-b", toolName: "Glob" },
    { type: "tool_input_delta", id: "tc-a", delta: '{"path":"a.ts"}' },
    { type: "tool_input_delta", id: "tc-b", delta: "{pattern: *.ts,}" },
    { type: "tool_input_end", id: "tc-b" },
    { type: "tool_input_end", id: "tc-a" },
    { type: "tool_call", toolCall: { id: "tc-b", name: "Glob", input: "{pattern: *.ts,}" } },
    { type: "tool_call", toolCall: { id: "tc-a", name: "Read", input: '{"path":"a.ts"}' } },
  ] as ModelStreamEvent[]) {
    out.push(...assembler.handle(ev));
  }
  const calls = out.filter(
    (e): e is Extract<ModelStreamEvent, { type: "tool_call" }> => e.type === "tool_call",
  );
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0]!.toolCall.input, { pattern: "*.ts" });
  assert.deepEqual(calls[1]!.toolCall.input, { path: "a.ts" });
});

test("R03 streaming tool-args 32 KiB blank loop guard aborts without cooling down healthy accounts and spares literal \\\\n", () => {
  const assembler = new StreamingToolCallAssembler();
  assembler.handle({ type: "tool_input_start", id: "tc-ok", toolName: "Write" });
  // Literal \\n repeated 20,000 times = 60,000 chars of escaped text, NOT consecutive blank!
  assembler.handle({
    type: "tool_input_delta",
    id: "tc-ok",
    delta: "\\\\n".repeat(20_000),
  });
  assembler.handle({ type: "tool_input_end", id: "tc-ok" });

  // Consecutive JSON-escaped whitespace reaching TOOL_ARGS_BLANK_LOOP_LIMIT trips guard
  assembler.handle({ type: "tool_input_start", id: "tc-loop", toolName: "Write" });
  let tripped: unknown;
  try {
    const chunk = "\\n \\u0020\\t".repeat(1024); // 4096 blank chars per chunk
    for (let i = 0; i < Math.ceil(TOOL_ARGS_BLANK_LOOP_LIMIT / 4096) + 1; i++) {
      assembler.handle({ type: "tool_input_delta", id: "tc-loop", delta: chunk });
    }
  } catch (err) {
    tripped = err;
  }
  assert.ok(tripped instanceof ModelProtocolError);
  assert.equal(tripped.code, ModelErrorCode.InvalidModelResponse);
  const classified = classifyModelFailure(tripped);
  assert.equal(classified.statusCode, undefined, "loop guard must not carry HTTP status that cools accounts");
  assert.equal(classified.retryable, false);
});

test("R04 OpenAI Responses foreign encrypted reasoning 400 strips foreign items on request copy once without mutating history", async () => {
  const foreignErr = new APICallError({
    message: "The encrypted content for item rs_1 could not be verified.",
    url: "https://api.openai.com/v1/responses",
    requestBodyValues: {},
    statusCode: 400,
    responseBody: JSON.stringify({
      error: {
        message: "encrypted reasoning was created for a different account or provider",
        code: "invalid_encrypted_content",
      },
    }),
  });
  assert.equal(isForeignEncryptedReasoningRejection(foreignErr), true);

  const history: ModelInputMessage[] = [
    { role: "user", content: "hello" },
    {
      role: "assistant",
      content: [
        {
          type: "reasoning",
          text: "thought",
          providerOptions: { openai: { reasoningEncryptedContent: "enc_blob_1", itemId: "rs_1" } },
        },
        { type: "text", text: "answer" },
      ],
    },
    { role: "user", content: "continue" },
  ];
  const repaired = repairReasoningHistoryAfterSignatureRejection(history, foreignErr, "openai");
  assert.ok(repaired);
  assert.equal((repaired[1]!.content as Array<{ type: string }>).length, 1);
  assert.equal((history[1]!.content as Array<{ type: string }>).length, 2, "original history untouched");

  // Stream runner retries once cleanly on foreign encrypted reasoning 400
  let attempts = 0;
  let secondAttemptHadReasoning = true;
  const resolved = mockResolved({ providerKind: "openai" });
  const events: ModelStreamEvent[] = [];
  for await (const ev of runStreamText({
    env: {},
    modelIoFullRetentionEnabled: false,
    request: { messages: history },
    resolved,
    resolveModel: () => resolved,
    retry: zeroRetry,
    streamIdleTimeoutMs: 1000,
    runtime: {
      async generateText() {
        throw new Error("unused");
      },
      streamText(opts: { messages?: unknown }) {
        attempts++;
        if (attempts === 1) {
          return {
            fullStream: (async function* () {
              yield { type: "error", error: foreignErr };
            })(),
          };
        }
        secondAttemptHadReasoning = JSON.stringify(opts.messages).includes("enc_blob_1");
        return {
          fullStream: (async function* () {
            yield { type: "text-delta", id: "t1", text: "Recovered" };
            yield { type: "finish", finishReason: "stop", totalUsage: { outputTokens: 2 } };
          })(),
        };
      },
    } as unknown as AiSdkModelRuntime,
  })) {
    events.push(ev);
  }
  assert.equal(attempts, 2);
  assert.equal(secondAttemptHadReasoning, false);
  assert.ok(events.some((e) => e.type === "text_delta" && e.text === "Recovered"));
});

test("R05-R07 carried retry-after, Bedrock context overflow, provider request compat, and generic 400 post-hoc reclassify", () => {
  // R05: carried retry-after from JSON body
  const carriedErr = new APICallError({
    message: "overloaded",
    url: "https://chatgpt.com/backend-api/codex/responses",
    requestBodyValues: {},
    statusCode: 529,
    responseBody: JSON.stringify({ error: { headers: { "retry-after": "15" } } }),
  });
  assert.equal(parseRetryAfterMs(undefined, carriedErr), 15_000);
  assert.equal(classifyModelFailure(carriedErr).retryAfterMs, 15_000);

  // R06: Bedrock "Input is too long."
  const bedrockErr = new APICallError({
    message: "Input is too long.",
    url: "https://bedrock-runtime.us-east-1.amazonaws.com",
    requestBodyValues: {},
    statusCode: 400,
  });
  assert.equal(isContextExceededFailure(bedrockErr), true);
  assert.equal(classifyModelFailure(bedrockErr).reason, ModelFailureReason.ContextExceeded);

  // R06: GPT-5/6 sampling strip scoped to OpenAI/Azure/Copilot; relays untouched
  const openaiStripped = applyProviderRequestCompat(
    { model: "gpt-6.1-sol", temperature: 0.1, top_p: 0.9, reasoning_effort: "medium" },
    { url: "https://api.openai.com/v1/chat/completions" },
  );
  assert.equal("temperature" in openaiStripped, false);
  assert.equal("top_p" in openaiStripped, false);

  const relayKept = applyProviderRequestCompat(
    { model: "gpt-6.1-sol", temperature: 0.1, top_p: 0.9, reasoning_effort: "medium" },
    { url: "https://openrouter.ai/api/v1/chat/completions" },
  );
  assert.equal(relayKept.temperature, 0.1);

  // R06: Mistral Chat strict fields fit without touching Responses or other vendors
  const mistralChat = applyProviderRequestCompat(
    {
      model: "mistral-large-latest",
      store: false,
      user: "u1",
      max_completion_tokens: 4096,
      seed: 7,
      parallel_tool_calls: true,
    },
    { url: "https://api.mistral.ai/v1/chat/completions" },
  );
  assert.equal("store" in mistralChat, false);
  assert.equal("user" in mistralChat, false);
  assert.equal("max_completion_tokens" in mistralChat, false);
  assert.equal(mistralChat.max_tokens, 4096);
  assert.equal(mistralChat.random_seed, 7);
  assert.equal(mistralChat.parallel_tool_calls, true);

  const mistralResponses = applyProviderRequestCompat(
    { model: "mistral-large-latest", store: false },
    { url: "https://api.mistral.ai/v1/responses" },
  );
  assert.equal(mistralResponses.store, false);

  // R06: Gemini 4 thinkingBudget -> thinkingLevel
  const gemini4 = applyProviderRequestCompat(
    {
      model: "gemini-4-hydrogen",
      generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 } },
    },
    { url: "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent" },
  );
  const tc = (gemini4.generationConfig as { thinkingConfig: Record<string, unknown> }).thinkingConfig;
  assert.equal(tc.thinkingBudget, undefined);
  assert.equal(tc.thinkingLevel, "medium");

  // R07: post-hoc generic 400 overflow reclassification
  const generic400 = new APICallError({
    message: "Inference request is invalid",
    url: "https://api.example.test/v1/chat/completions",
    requestBodyValues: {},
    statusCode: 400,
    responseBody: JSON.stringify({ error: { message: "Inference request is invalid" } }),
  });
  const baseFailure = classifyModelFailure(generic400);
  assert.equal(baseFailure.reason, ModelFailureReason.InvalidRequest);
  const smallCheck = reclassifyGenericContextOverflow400(baseFailure, {
    estimatedConservativeTokens: estimatePromptTokensConservative("hello"),
    contextWindow: 128_000,
    error: generic400,
  });
  assert.equal(smallCheck.reason, ModelFailureReason.InvalidRequest, "small prompt stays InvalidRequest");
  const bigCheck = reclassifyGenericContextOverflow400(baseFailure, {
    estimatedConservativeTokens: 130_000,
    contextWindow: 128_000,
    error: generic400,
  });
  assert.equal(bigCheck.reason, ModelFailureReason.ContextExceeded);
});
