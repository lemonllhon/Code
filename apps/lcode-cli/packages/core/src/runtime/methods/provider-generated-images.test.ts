import assert from "node:assert/strict";
import test from "node:test";
import {
  createTraceId,
  type MessageId,
  type Model,
  type ModelStreamEvent,
  type ModelStreamingPayload,
} from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { consumeModelTextStream } from "./model-stream.js";
import { getGeneratedImage } from "./provider-generated-images.js";

test("provider PNG results decode to binary artifacts", () => {
  const result =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=";
  assert.deepEqual(getGeneratedImage({ result }), {
    content: Buffer.from(result, "base64"),
    contentType: "image/png",
    extension: ".png",
  });
});

test("missing, malformed and unsupported results are not attachments", () => {
  for (const output of [undefined, {}, { result: "invalid!" }, { result: "aGVsbG8=" }]) {
    assert.equal(getGeneratedImage(output), undefined);
  }
});

test("an image-only response publishes one attachment per provider call before finish", async () => {
  const output = {
    result:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=",
  };
  const streamed: ModelStreamingPayload[] = [];
  const stored: string[] = [];
  const runtime = {
    sessionId: "session",
    artifactStore: {
      async writeToolResultBinaryArtifact({ toolCallId }: { toolCallId: string }) {
        stored.push(toolCallId);
        return { uri: `lcode-artifact://${toolCallId}` };
      },
    },
    async emitModelStreamingEvent(payload: ModelStreamingPayload) {
      streamed.push(payload);
    },
  } as unknown as AgentRuntimeInternal;
  const model = {
    async *streamText(): AsyncGenerator<ModelStreamEvent> {
      for (const id of ["first", "second"]) {
        yield {
          type: "tool_input_start",
          id,
          toolName: "image_generation",
          providerExecuted: true,
        };
        yield { type: "tool_input_end", id };
        yield {
          type: "tool_call",
          toolCall: { id, name: "image_generation", providerExecuted: true, input: {} },
        };
        yield { type: "provider_image_result", id, output };
        yield { type: "provider_image_result", id, output };
      }
      yield { type: "provider_image_result", id: "unmatched", output };
      yield { type: "finish", finishReason: "stop", usage: {} };
    },
  } as unknown as Model;
  const result = await consumeModelTextStream.call(
    runtime,
    {
      assistantMessageId: "assistant" as MessageId,
      events: [],
      messages: [],
      model,
      tools: [],
      traceContext: { traceId: createTraceId() },
    },
    {
      contextUsageBreakdown: [],
      executionModelSelection: { providerId: model.providerId, modelId: model.modelId },
      finishAssembly() {},
      model,
      modelInvocationContext: {},
      modelRequest: { messages: [] },
    },
  );
  assert.deepEqual(stored, ["first", "second"]);
  assert.deepEqual(
    streamed.map((event) => event.kind),
    ["text_delta", "finish"],
  );
  assert.equal(streamed[0]?.delta, result.text);
  assert.equal(
    result.text,
    "![Image](lcode-artifact://first)\n\n![Image](lcode-artifact://second)",
  );
});
