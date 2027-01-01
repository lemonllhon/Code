import {
  ModelRetryBudget,
  type ModelInvocationContext,
  type ModelNetworkStatusEvent,
  type TraceContext,
} from "@lcode/contracts";
import {
  createRegistryProviderConfig,
  parseProviderConfig,
  type RegistryModelConfig,
} from "@lcode/provider";
import { AiSdkModelAdapter } from "./runner.js";
import type { AiSdkModelRuntime } from "./runner-runtime.js";

export const contextProtocols = [
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
] as const;
export const contextAccessKinds = [
  "api-key",
  "oauth-account",
  "zhipu-account",
  "oauth-bound",
  "api-bound",
] as const;
export type ContextAccessKind = (typeof contextAccessKinds)[number];
const modelConfig = {
  properties: {
    contextWindow: 128_000,
    inputFormat: {
      supportsText: true,
      supportsImage: false,
      supportsAudio: false,
      supportsPdf: false,
      supportsVideo: false,
    },
    outputFormat: { supportsText: true },
    supportsToolCall: true,
    supportsJsonSchemaOutput: true,
    supportsMidConversationSystem: true,
    supportsNativeWebSearch: false,
    requiresMfjsToolSchema: false,
  },
  optionSpecs: {
    reasoningLevel: { values: ["none"], map: '{"reasoning_effort": reasoningLevel}' },
    maxOutputTokens: { max: 4096, map: '{"max_tokens": maxOutputTokens}' },
  },
} as unknown as RegistryModelConfig;

export function contextAdapterFixture(input: {
  protocol?: (typeof contextProtocols)[number];
  access?: ContextAccessKind;
  channelId?: string;
  providerId?: string;
  marker?: string;
  chunks?: (attempt: number, signal?: AbortSignal) => AsyncIterable<unknown>;
  authAvailable?: boolean;
}) {
  const marker = input.marker ?? "fixture";
  const accessKind = input.access ?? "oauth-account";
  const bound = accessKind.endsWith("-bound");
  const rawType =
    accessKind === "api-bound"
      ? "api-key"
      : accessKind === "oauth-bound"
        ? "oauth-account"
        : accessKind;
  const access =
    rawType === "api-key"
      ? { type: "api-key", apiKey: "synthetic-only" }
      : rawType === "zhipu-account"
        ? { type: "zhipu-account", accountType: "zai", mode: "start-plan", entitled: true }
        : { type: "oauth-account", channelId: input.channelId ?? "workbuddy-ai" };
  const parsed = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      access,
      api: {
        type: input.protocol ?? "openai-chat-completions",
        baseUrl: "https://fixture.invalid/v1",
      },
    }),
  );
  if (!parsed.ok) throw new Error("Invalid synthetic provider fixture");
  const counts = { auth: 0, sdk: 0, admitted: 0, released: 0 };
  const events: ModelNetworkStatusEvent[] = [];
  const order: string[] = [];
  const auth = async () => {
    counts.auth++;
    order.push("auth");
    return input.authAvailable === false ? undefined : { apiKey: `synthetic-${marker}` };
  };
  const usage = { inputTokens: 2, outputTokens: 1, totalTokens: 3 };
  const sdk: AiSdkModelRuntime = {
    async generateText() {
      counts.sdk++;
      order.push("sdk");
      return {
        text: marker,
        toolCalls: [],
        toolResults: [],
        reasoning: [],
        sources: [],
        finishReason: "stop",
        usage,
        totalUsage: usage,
        response: { headers: {} },
      } as unknown as Awaited<ReturnType<AiSdkModelRuntime["generateText"]>>;
    },
    streamText(options) {
      counts.sdk++;
      order.push("sdk");
      const attempt = counts.sdk;
      return {
        fullStream:
          input.chunks?.(attempt, options.abortSignal) ??
          (async function* () {
            yield { type: "text-start", id: "text" };
            yield { type: "text-delta", id: "text", text: marker };
            yield { type: "text-end", id: "text" };
            yield { type: "finish", finishReason: "stop", totalUsage: usage };
          })(),
      } as ReturnType<AiSdkModelRuntime["streamText"]>;
    },
  };
  const adapter = new AiSdkModelAdapter({
    env: {},
    runtime: sdk,
    retry: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, jitter: false, backoffFactor: 1 },
  });
  const model = adapter.createModel({
    providerId: input.providerId ?? (rawType === "api-key" ? "fixture-api" : "oauth:fixture"),
    modelId: "fixture-model",
    providerConfig: parsed.config,
    modelConfig,
    options: { reasoningLevel: "none", maxOutputTokens: 64 },
    ...(bound ? { requestDependencies: { requestAuth: { source: { resolve: auth } } } } : {}),
  });
  const context: ModelInvocationContext = {
    metadata: { marker },
    traceContext: {
      traceId: `fixture-trace-${marker}`,
      sessionId: `fixture-session-${marker}`,
    } as TraceContext,
    modelRetryBudget: ModelRetryBudget.SingleAttempt,
    modelRequestAdmission: {
      async acquire() {
        counts.admitted++;
        order.push("admit");
        return {
          publish() {},
          release() {
            counts.released++;
            order.push("release");
          },
        };
      },
    },
    statusSink: {
      publish(event) {
        events.push(event);
      },
    },
    refreshRuntimeHeadersBeforeAttempt: async () => ({
      headersApplied: input.authAvailable !== false,
      requestAuth: await auth(),
    }),
  };
  return {
    model,
    context,
    counts,
    events,
    order,
    accessKind,
    rawType,
    bound,
    close: () => adapter.disposeAndWait(),
  };
}
