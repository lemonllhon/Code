import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, createCoreError, type Model } from "@lcode/contracts";
import { createMemoryReviewModel } from "./review-model.js";

function makeModel(generateText: Model["generateText"], reasoningLevel?: string): Model {
  return {
    providerId: "test-provider",
    modelId: "test-model",
    options: reasoningLevel ? { reasoningLevel } : {},
    optionSpecs: { maxOutputTokens: { max: 8192 }, reasoningLevel: { values: [] } },
    properties: {
      contextWindow: 128_000,
      inputFormat: {
        supportsAudio: false,
        supportsImage: false,
        supportsPdf: false,
        supportsText: true,
        supportsVideo: false,
      },
      outputFormat: { supportsText: true },
      supportsToolCall: false,
      supportsMidConversationSystem: true,
    },
    streamText: () => {
      throw new Error("unused");
    },
    generateText,
  } as unknown as Model;
}

test("createMemoryReviewModel retries once on transient 502 / connect timeout then succeeds", async () => {
  let calls = 0;
  const model = createMemoryReviewModel(
    makeModel(async () => {
      calls += 1;
      if (calls === 1) {
        const err = Object.assign(new Error("timeout: connect"), { statusCode: 502 });
        throw err;
      }
      return { text: '{"items":[]}', finishReason: "stop", usage: {} };
    }),
    undefined,
    undefined,
    { transientRetryDelayMs: 5 },
  );

  const res = await model.generateText({ messages: [{ role: "user", content: "extract" }] });
  assert.equal(calls, 2);
  assert.equal(res.text, '{"items":[]}');
});

test("createMemoryReviewModel caps transient network retry at 1 attempt", async () => {
  let calls = 0;
  const model = createMemoryReviewModel(
    makeModel(async () => {
      calls += 1;
      throw Object.assign(new Error("upstream bad gateway"), { statusCode: 502 });
    }),
    undefined,
    undefined,
    { transientRetryDelayMs: 5 },
  );

  await assert.rejects(
    model.generateText({ messages: [{ role: "user", content: "extract" }] }),
    /bad gateway/,
  );
  assert.equal(calls, 2);
});

test("createMemoryReviewModel never retries 4xx, context_exceeded, AbortError, or length finish", async () => {
  for (const [label, impl] of [
    [
      "HTTP 400",
      async () => {
        throw Object.assign(new Error("bad request"), { statusCode: 400 });
      },
    ],
    [
      "context_exceeded",
      async () => {
        throw createCoreError(CoreErrorType.ModelContextExceeded, "context window exceeded");
      },
    ],
    [
      "AbortError",
      async () => {
        throw new DOMException("aborted", "AbortError");
      },
    ],
  ] as const) {
    let calls = 0;
    const model = createMemoryReviewModel(
      makeModel(async () => {
        calls += 1;
        return await impl();
      }),
      undefined,
      undefined,
      { transientRetryDelayMs: 5 },
    );
    await assert.rejects(model.generateText({ messages: [{ role: "user", content: "x" }] }));
    assert.equal(calls, 1, `expected 0 retries for ${label}`);
  }

  let lengthCalls = 0;
  const lengthModel = createMemoryReviewModel(
    makeModel(async () => {
      lengthCalls += 1;
      return { text: '{"partial":', finishReason: "length", usage: {} };
    }),
    undefined,
    undefined,
    { transientRetryDelayMs: 5 },
  );
  const res = await lengthModel.generateText({ messages: [{ role: "user", content: "x" }] });
  assert.equal(lengthCalls, 1);
  assert.equal(res.finishReason, "length");
});

test("createMemoryReviewModel aborts immediately during retry backoff delay", async () => {
  let calls = 0;
  const controller = new AbortController();
  const model = createMemoryReviewModel(
    makeModel(async () => {
      calls += 1;
      setTimeout(() => controller.abort(), 15);
      throw new Error("timeout: connect");
    }),
    undefined,
    undefined,
    { transientRetryDelayMs: 5_000 },
  );

  await assert.rejects(
    model.generateText({
      messages: [{ role: "user", content: "x" }],
      abortSignal: controller.signal,
    }),
    /AbortError/i,
  );
  assert.equal(calls, 1);
});
