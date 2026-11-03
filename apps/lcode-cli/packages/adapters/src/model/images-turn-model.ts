import { randomUUID } from "node:crypto";
import type { createOpenAI } from "@ai-sdk/openai";
import {
  getCurrentModelInvocationContext,
  ModelErrorCode,
  ModelProtocolError,
} from "@lcode/contracts";
import { assertTextModelEndpoint } from "./runner-model-request.js";

type OpenAIProvider = ReturnType<typeof createOpenAI>;
type ImageModel = ReturnType<OpenAIProvider["imageModel"]>;
type LanguageModel = ReturnType<OpenAIProvider["responses"]>;
type ModelStream = Awaited<ReturnType<LanguageModel["doStream"]>>["stream"];
type StreamPart = ModelStream extends ReadableStream<infer Part> ? Part : never;

export function createImagesTurnModel(
  image: ImageModel,
  identity: Parameters<typeof assertTextModelEndpoint>[0],
): LanguageModel {
  return {
    specificationVersion: "v3",
    provider: image.provider,
    modelId: image.modelId,
    supportedUrls: {},
    async doGenerate() {
      assertTextModelEndpoint(identity);
      throw new Error("Expected an Images model");
    },
    async doStream({ abortSignal, headers }) {
      const prompt = getCurrentModelInvocationContext()?.imageGenerationPrompt;
      if (!prompt) {
        assertTextModelEndpoint(identity);
        throw new ModelProtocolError(ModelErrorCode.InvalidModelRequest, "Missing image prompt.");
      }
      abortSignal?.throwIfAborted();
      let result: Awaited<ReturnType<ImageModel["doGenerate"]>>;
      try {
        result = await image.doGenerate({
          prompt,
          n: 1,
          size: undefined,
          aspectRatio: undefined,
          seed: undefined,
          files: undefined,
          mask: undefined,
          providerOptions: {},
          abortSignal,
          headers,
        });
        abortSignal?.throwIfAborted();
      } catch {
        abortSignal?.throwIfAborted();
        // 生图可能在响应丢失前已计费，不能沿文本 5xx 路径自动重复派发。
        throw new ModelProtocolError(
          ModelErrorCode.InvalidModelResponse,
          "Image generation could not be confirmed. Check the provider before sending again.",
          { retryable: false, source: "provider" },
        );
      }

      const output = result.images[0];
      if (!output?.length) {
        throw new ModelProtocolError(
          ModelErrorCode.InvalidModelResponse,
          "The Images API returned no image.",
          { retryable: false, source: "provider" },
        );
      }
      const toolCallId = `ig_${randomUUID()}`;
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: result.warnings });
            controller.enqueue({
              type: "tool-call",
              toolCallId,
              toolName: "image_generation",
              providerExecuted: true,
              dynamic: true,
              input: "{}",
            });
            controller.enqueue({
              type: "tool-result",
              toolCallId,
              toolName: "image_generation",
              dynamic: true,
              result: {
                result:
                  typeof output === "string" ? output : Buffer.from(output).toString("base64"),
              },
            });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: {
                  total: result.usage?.inputTokens,
                  noCache: undefined,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: {
                  total: result.usage?.outputTokens,
                  text: undefined,
                  reasoning: undefined,
                },
              },
            });
            controller.close();
          },
        }),
        response: { headers: result.response.headers },
      };
    },
  };
}
