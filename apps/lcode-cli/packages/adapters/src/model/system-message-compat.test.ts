import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, streamText } from "ai";
import { parseProviderConfig, type RegistryProviderConfig } from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { createGenerateTextOptions, createStreamTextOptions } from "./runner-options.js";
import { createStatusContext } from "./runner-status.js";
import type { AiSdkModelTextRequest } from "./runner-runtime.js";
import { toAiSdkMessages } from "./transform.js";

test("OpenAI-compatible requests serialize project guidance within the leading system message", async () => {
  const messages = toAiSdkMessages(
    [
      { role: "system", content: "Built-in agent instructions." },
      { role: "system", content: "\n\n# Project model guidance\n\nSummarize the findings." },
      { role: "user", content: "Review the changes." },
    ],
    { providerKind: "openai-compatible" },
  );
  let wireMessages: unknown;
  const model = createOpenAICompatible({
    name: "wire-test",
    baseURL: "https://example.invalid",
    apiKey: "test",
    fetch: async (_input, init) => {
      wireMessages = JSON.parse(String(init?.body)).messages;
      throw new Error("request body captured");
    },
  })("wire-model");
  await assert.rejects(
    generateText({ model, messages, allowSystemInMessages: true, maxRetries: 0 }),
    /request body captured/u,
  );
  assert.deepEqual(wireMessages, [
    {
      role: "system",
      content:
        "Built-in agent instructions.\n\n# Project model guidance\n\nSummarize the findings.",
    },
    { role: "user", content: "Review the changes." },
  ]);
});

for (const scope of [
  { name: "third-party API", baseUrl: "https://fixture.invalid/v1", thirdParty: true },
  { name: "official API", baseUrl: "https://api.openai.com/v1", thirdParty: false },
  { name: "OAuth", baseUrl: "https://fixture.invalid/v1", thirdParty: false, oauth: true },
]) {
  test(`Responses ${scope.name} preserves project guidance and the system prefix on the wire`, async (t) => {
    const wire: Array<Array<{ role: string; content: unknown }>> = [];
    const execution = new AiSdkModelExecution(
      {},
      {
        transport: async (url, init) => {
          wire.push((await new Request(url, init).json()).input);
          return Response.json({ error: { message: "request body captured" } }, { status: 400 });
        },
      },
    );
    t.after(() => execution.dispose());
    const provider = parseProviderConfig({
      group: "standard-personal",
      api: { type: "openai-responses", baseUrl: scope.baseUrl },
      access: scope.oauth
        ? { type: "oauth-account", channelId: "copilot" }
        : { type: "api-key", apiKey: "fixture-only" },
    }) as RegistryProviderConfig;
    const model = execution
      .bindModel({
        providerId: "fixture-provider",
        modelId: "fixture-model",
        providerConfig: provider,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: { map: "{}" },
          maxOutputTokens: { map: "{}" },
        },
      })
      .resolveRequest({
        options: { reasoningLevel: "medium", maxOutputTokens: 128 },
        ...(scope.oauth
          ? {
              requestAuth: {
                apiKey: "fixture-ticket",
                baseURL: "http://127.0.0.1:19731/v1",
                protocol: "openai-responses" as const,
              },
            }
          : {}),
      });
    const resolved = {
      ...model,
      properties: {
        requiresMfjsToolSchema: false,
        contextWindow: 4096,
        inputFormat: {
          supportsText: true,
          supportsImage: false,
          supportsVideo: false,
          supportsAudio: false,
          supportsPdf: false,
        },
        outputFormat: { supportsText: true },
        supportsToolCall: false,
        supportsJsonSchemaOutput: false,
        supportsNativeWebSearch: false,
        supportsMidConversationSystem: false,
      },
    };
    const request: AiSdkModelTextRequest = {
      messages: [
        { role: "system", content: "Built-in agent instructions." },
        { role: "system", content: "\n\nEnvironment context." },
        { role: "system", content: "\n\n# Project model guidance\n\nSummarize the findings." },
        { role: "user", content: "Review the changes." },
      ],
    };
    const original = structuredClone(request.messages);
    const input = {
      resolved,
      request,
      includeModelIO: false,
      statusContext: createStatusContext({ request, resolved, transport: "sse", maxAttempts: 1 }),
    };
    await assert.rejects(generateText(createGenerateTextOptions(input)), /request body captured/u);
    let streamError: unknown;
    await streamText({
      ...createStreamTextOptions(input),
      onError: ({ error }) => {
        streamError = error;
      },
    }).consumeStream();
    assert.match(String(streamError), /request body captured/u);
    const prefix = scope.thirdParty
      ? [
          {
            role: "system",
            content: original
              .slice(0, 3)
              .map(({ content }) => content)
              .join(""),
          },
        ]
      : original.slice(0, 3);
    // 第三方 Responses 网关依赖显式消息类型，官方 API 和 OAuth 仍沿用 SDK 的原始结构。
    const expected = [
      ...prefix,
      { role: "user", content: [{ type: "input_text", text: "Review the changes." }] },
    ].map((message) => (scope.thirdParty ? { ...message, type: "message" } : message));
    assert.deepEqual(wire, [expected, expected]);
    assert.deepEqual(request.messages, original);
  });
}
