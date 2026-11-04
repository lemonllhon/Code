import assert from "node:assert/strict";
import test from "node:test";
import type { Model, ModelRequest } from "@lcode/contracts";
import { createTextOnlyRecoveryModel } from "./text-only-recovery-model.js";

test("text recovery keeps the original model execution boundaries and removes native media state", async () => {
  const calls: ModelRequest[] = [];
  const base = {
    providerId: "fixture",
    modelId: "fixture",
    privacyScope: "original-scope",
    executionPolicy: {},
    properties: {
      inputFormat: {
        supportsText: true,
        supportsImage: true,
        supportsPdf: true,
        supportsVideo: true,
      },
    },
    optionSpecs: {},
    options: { speed: "fast" },
    nativeCompactionCapability: {},
    compact: async () => {
      throw new Error("native state must not be used");
    },
    bind(options: object) {
      return { ...base, options: { ...base.options, ...options } };
    },
    generateText: async (request: ModelRequest) => {
      calls.push(request);
      return { text: "ok", usage: {}, finishReason: "stop" };
    },
    streamText: async function* (request: ModelRequest) {
      calls.push(request);
      yield { type: "text_delta", text: "ok" };
    },
  } as unknown as Model;
  const wrapped = createTextOnlyRecoveryModel(base).bind({ maxOutputTokens: 100 });
  const controller = new AbortController();
  const request = {
    nativeContext: { marker: "old-media-window", window: {} },
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "user description" },
          { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,eA==" },
        ],
      },
    ],
    abortSignal: controller.signal,
    tools: [],
  } as unknown as ModelRequest;
  const original = JSON.stringify(request.messages);
  await wrapped.generateText(request);
  for await (const _ of wrapped.streamText(request)) {
    /* consume bound original stream */
  }
  assert.equal(wrapped.providerId, base.providerId);
  assert.equal(wrapped.modelId, base.modelId);
  assert.equal(wrapped.privacyScope, base.privacyScope);
  assert.equal(wrapped.executionPolicy, base.executionPolicy);
  assert.deepEqual(wrapped.options, { speed: "fast", maxOutputTokens: 100 });
  assert.equal(wrapped.nativeCompactionCapability, undefined);
  assert.equal(wrapped.compact, undefined);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.nativeContext, undefined);
    assert.equal(call.abortSignal, controller.signal);
    assert.equal(call.tools, request.tools);
    assert.doesNotMatch(JSON.stringify(call.messages), /data:image/);
    assert.match(JSON.stringify(call.messages), /user description/);
  }
  assert.equal(JSON.stringify(request.messages), original);
  assert.equal(base.properties.inputFormat.supportsImage, true);
});
