import assert from "node:assert/strict";
import test from "node:test";
import { APICallError } from "ai";
import {
  createModelId,
  createModelProviderId,
  ModelErrorCode,
  type ModelNetworkStatusEvent,
  type ModelStreamEvent,
} from "@lcode/contracts";
import { AiSdkModelAdapterError } from "./errors.js";
import type {
  ResolvedAiSdkModel,
  AiSdkModelRuntime,
  AiSdkStreamTextResult,
} from "./runner-runtime.js";
import { runStreamText } from "./runner-stream.js";

function createResolvedModel(): ResolvedAiSdkModel {
  return {
    model: {} as ResolvedAiSdkModel["model"],
    modelId: createModelId("gpt-test"),
    providerId: createModelProviderId("test-provider"),
    providerKind: "openai",
    baseURL: "https://provider.invalid/v1",
    providerOptions: { apiFormat: "openai-responses" },
    properties: {
      contextWindow: 128_000,
      inputFormat: {
        supportsText: true,
        supportsImage: false,
        supportsVideo: false,
        supportsAudio: false,
        supportsPdf: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: true,
      supportsJsonSchemaOutput: false,
      requiresMfjsToolSchema: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    },
  };
}

function createFakeStreamResult(
  chunks: Array<Record<string, unknown>>,
  onClosed?: () => void,
): AiSdkStreamTextResult {
  async function* generate() {
    try {
      for (const chunk of chunks) {
        yield chunk;
      }
    } finally {
      onClosed?.();
    }
  }
  const stream = generate();
  return {
    fullStream: stream as unknown as AiSdkStreamTextResult["fullStream"],
    usage: Promise.resolve({ inputTokens: 10, outputTokens: 5, totalTokens: 15 }),
    finishReason: Promise.resolve("stop"),
    response: Promise.resolve({ headers: {} }),
    providerMetadata: Promise.resolve({}),
    consumeStream: async () => {},
  } as unknown as AiSdkStreamTextResult;
}

test("stream error chunk retries cleanly even after settleAttempt aborts attemptAbortController", async () => {
  const attemptSignals: Array<AbortSignal | undefined> = [];
  let attemptCount = 0;
  let attempt1Closed = false;

  const runtime: AiSdkModelRuntime = {
    generateText: async () => {
      throw new Error("unexpected generateText");
    },
    streamText: (options) => {
      attemptCount += 1;
      attemptSignals.push(options.abortSignal);
      if (attemptCount === 1) {
        const retryable500 = new APICallError({
          message: "Concurrency limit exceeded for user, please retry later",
          url: "https://provider.invalid/v1/responses",
          requestBodyValues: {},
          statusCode: 500,
          responseHeaders: {},
          isRetryable: true,
        });
        return createFakeStreamResult(
          [{ type: "start" }, { type: "error", error: retryable500 }],
          () => {
            attempt1Closed = true;
          },
        );
      }
      return createFakeStreamResult([
        { type: "start" },
        { type: "text-start", id: "t1" },
        { type: "text-delta", id: "t1", text: "recovered after retry" },
        { type: "text-end", id: "t1" },
        {
          type: "finish",
          finishReason: "stop",
          totalUsage: { inputTokens: 12, outputTokens: 4, totalTokens: 16 },
        },
      ]);
    },
  };

  const callerController = new AbortController();
  const statusEvents: ModelNetworkStatusEvent[] = [];
  const emitted: ModelStreamEvent[] = [];

  for await (const event of runStreamText({
    env: { LCODE_RUNTIME_ENV: "test" },
    modelIoFullRetentionEnabled: false,
    request: {
      abortSignal: callerController.signal,
      messages: [{ role: "user", content: "hello" }],
    },
    resolved: createResolvedModel(),
    resolveModel: () => createResolvedModel(),
    retry: { maxAttempts: 3, baseDelayMs: 5, maxDelayMs: 10, backoffFactor: 1, jitter: false },
    runtime,
    streamIdleTimeoutMs: 10_000,
    statusSink: {
      publish: (event) => {
        statusEvents.push(event);
      },
    },
  })) {
    emitted.push(event);
  }

  assert.equal(
    attemptCount,
    2,
    "stream error chunk must advance to attempt #2 instead of self-cancelling",
  );
  assert.equal(attempt1Closed, true, "attempt #1 iterator should be closed before retry");
  assert.equal(
    attemptSignals[0]?.aborted,
    true,
    "attempt #1 per-attempt signal is aborted by settleAttempt",
  );
  assert.equal(
    attemptSignals[1]?.aborted,
    false,
    "attempt #2 must receive a fresh unaborted signal",
  );
  assert.equal(callerController.signal.aborted, false, "outer caller signal remains unaborted");

  const textDeltas = emitted
    .filter(
      (event): event is Extract<ModelStreamEvent, { type: "text_delta" }> =>
        event.type === "text_delta",
    )
    .map((event) => event.text)
    .join("");
  assert.equal(textDeltas, "recovered after retry");

  assert.equal(
    statusEvents.some(
      (event) => event.type === "model_request_failed" && event.reason === "cancelled",
    ),
    false,
    "must not emit a false cancelled status event during retry backoff",
  );
  assert.ok(
    statusEvents.some((event) => event.type === "model_retry_scheduled" && event.nextAttempt === 2),
  );
  assert.ok(
    statusEvents.some((event) => event.type === "model_request_completed" && event.attempt === 2),
  );
});

test("stream error chunk backoff still aborts immediately when outer caller signal cancels", async () => {
  let attemptCount = 0;
  const callerController = new AbortController();

  const runtime: AiSdkModelRuntime = {
    generateText: async () => {
      throw new Error("unexpected generateText");
    },
    streamText: () => {
      attemptCount += 1;
      const retryable500 = new APICallError({
        message: "Concurrency limit exceeded for user, please retry later",
        url: "https://provider.invalid/v1/responses",
        requestBodyValues: {},
        statusCode: 500,
        responseHeaders: {},
        isRetryable: true,
      });
      return createFakeStreamResult([{ type: "error", error: retryable500 }]);
    },
  };

  const statusEvents: ModelNetworkStatusEvent[] = [];

  await assert.rejects(
    async () => {
      for await (const _event of runStreamText({
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        request: {
          abortSignal: callerController.signal,
          messages: [{ role: "user", content: "hello" }],
        },
        resolved: createResolvedModel(),
        resolveModel: () => createResolvedModel(),
        retry: {
          maxAttempts: 3,
          baseDelayMs: 5_000,
          maxDelayMs: 5_000,
          backoffFactor: 1,
          jitter: false,
        },
        runtime,
        streamIdleTimeoutMs: 10_000,
        statusSink: {
          publish: (event) => {
            statusEvents.push(event);
            if (event.type === "model_retry_scheduled") {
              setTimeout(() => callerController.abort(new Error("user stopped")), 10);
            }
          },
        },
      })) {
        // consume
      }
    },
    (error: unknown) => {
      assert.ok(error instanceof AiSdkModelAdapterError);
      assert.equal(error.code, ModelErrorCode.ModelRequestCancelled);
      return true;
    },
  );

  assert.equal(attemptCount, 1, "caller cancellation during retry backoff must prevent attempt #2");
  assert.ok(
    statusEvents.some(
      (event) => event.type === "model_request_failed" && event.reason === "cancelled",
    ),
  );
});
