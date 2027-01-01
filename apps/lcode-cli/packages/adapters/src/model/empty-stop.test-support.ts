import { createModelId, createModelProviderId, type ModelStreamEvent } from "@lcode/contracts";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import {
  defaultRuntime,
  type AiSdkGenerateTextResult,
  type AiSdkModelRuntime,
  type AiSdkStreamTextResult,
  type ResolvedAiSdkModel,
} from "./runner-runtime.js";

const usage = { inputTokens: 11, outputTokens: 7, totalTokens: 18 };
export const thought = { type: "reasoning", text: "checking" };
export const delta = { type: "reasoning-delta", id: "r", text: thought.text };
export const finish = {
  type: "finish",
  finishReason: "stop",
  rawFinishReason: "stop",
  totalUsage: usage,
};
export const generated = { ...finish, text: "\n", reasoning: [thought] };
export const serverToolUse = { raw: { server_tool_use: { web_fetch_requests: 1 } } };
const retry = { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false };

export function fixture(
  options: {
    stream?: unknown[][];
    generated?: unknown[];
    optedOut?: boolean;
    blankStop?: boolean;
    emptyStopContinuation?: true;
    compact?: boolean;
    model?: ResolvedAiSdkModel["model"];
    collectSse?: boolean;
  } = {},
) {
  const resolved: ResolvedAiSdkModel = {
    model: options.model ?? "fixture/empty-stop",
    modelId: createModelId("deepseek-v4.1-flash"),
    providerId: createModelProviderId("oauth:workbuddy"),
    providerKind: "openai-compatible",
    generateTextTransport: options.collectSse ? "sse" : undefined,
    properties: {
      contextWindow: 128000,
      requiresMfjsToolSchema: false,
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
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: false,
    },
  };
  let calls = 0;
  const runtime: AiSdkModelRuntime = options.model
    ? defaultRuntime
    : {
        async generateText() {
          calls++;
          const result: unknown = options.generated?.[calls - 1] ?? generated;
          return result as AiSdkGenerateTextResult;
        },
        streamText() {
          calls++;
          const parts = options.stream?.[calls - 1] ?? [delta, finish];
          async function* chunks(): AsyncIterable<unknown> {
            yield { type: "start" };
            yield* parts;
          }
          return { fullStream: chunks() } as AiSdkStreamTextResult;
        },
      };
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
      allowBlankStopContinuation: options.blankStop,
      emptyStopContinuation: options.emptyStopContinuation,
      preserveProviderStreamBoundaries: options.compact,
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
