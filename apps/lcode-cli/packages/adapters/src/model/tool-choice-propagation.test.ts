import assert from "node:assert/strict";
import test from "node:test";
import {
  parseModelConfig,
  parseProviderConfig,
  type RegistryModelConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { AiSdkModelAdapter } from "./runner.js";

function createToolCapableModelConfig(): RegistryModelConfig {
  return parseModelConfig({
    properties: {
      requiresMfjsToolSchema: false,
      contextWindow: 16384,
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
    optionSpecs: {
      reasoningLevel: { values: ["medium"], map: "{}" },
      maxOutputTokens: { max: 4096, map: "{}" },
    },
  }) as RegistryModelConfig;
}

const sampleTool = {
  name: "Read",
  description: "Read a file",
  inputSchema: {
    type: "object",
    properties: { file_path: { type: "string" } },
    required: ["file_path"],
  },
};

test("AiSdkModelAdapter forwards toolChoice='none' with tools intact across OpenAI Responses generateText and streamText", async (t) => {
  const bodies: Array<{ tool_choice?: unknown; tools?: unknown }> = [];
  const execution = new AiSdkModelExecution(
    {},
    {
      transport: async (url, init) => {
        bodies.push(await new Request(url, init).json());
        return Response.json({ error: { message: "wire body captured" } }, { status: 400 });
      },
    },
  );
  const adapter = new AiSdkModelAdapter({ retry: { maxAttempts: 1 } });
  (adapter as unknown as { execution: AiSdkModelExecution }).execution = execution;
  t.after(() => execution.dispose());

  const providerConfig = parseProviderConfig({
    group: "standard-personal",
    api: { type: "openai-responses", baseUrl: "https://api.openai.com/v1" },
    access: { type: "api-key", apiKey: "fixture-only" },
  }) as RegistryProviderConfig;

  const model = adapter.createModel({
    providerId: "fixture-openai",
    modelId: "fixture-responses",
    providerConfig,
    modelConfig: createToolCapableModelConfig(),
    options: { reasoningLevel: "medium", maxOutputTokens: 256 },
  });
  const req = {
    messages: [{ role: "user" as const, content: "Synthesize final report." }],
    tools: [sampleTool],
    toolChoice: "none" as const,
  };

  await assert.rejects(model.generateText(req));
  await assert.rejects(async () => {
    for await (const _event of model.streamText(req)) {
      // consume until captured 400 error
    }
  });

  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.equal(body.tool_choice, "none");
    assert.equal(Array.isArray(body.tools) ? body.tools.length : 0, 1);
  }
});

test("AiSdkModelAdapter forwards toolChoice='none' with tools intact across Anthropic Messages and OpenAI Chat Completions", async (t) => {
  const cases = [
    {
      apiType: "anthropic-messages" as const,
      baseUrl: "https://api.anthropic.com/v1",
      modelId: "claude-sonnet-4-5",
      expectedToolChoice: { type: "none" },
    },
    {
      apiType: "openai-chat-completions" as const,
      baseUrl: "https://api.openai.com/v1",
      modelId: "gpt-4.1",
      expectedToolChoice: "none",
    },
  ];
  for (const tc of cases) {
    const bodies: Array<{ tool_choice?: unknown; tools?: unknown }> = [];
    const execution = new AiSdkModelExecution(
      {},
      {
        transport: async (url, init) => {
          bodies.push(await new Request(url, init).json());
          return Response.json(
            {
              type: "error",
              error: { type: "invalid_request_error", message: "wire body captured" },
            },
            { status: 400 },
          );
        },
      },
    );
    const adapter = new AiSdkModelAdapter({ retry: { maxAttempts: 1 } });
    (adapter as unknown as { execution: AiSdkModelExecution }).execution = execution;
    t.after(() => execution.dispose());

    const providerConfig = parseProviderConfig({
      group: "standard-personal",
      api: { type: tc.apiType, baseUrl: tc.baseUrl },
      access: { type: "api-key", apiKey: "fixture-only" },
    }) as RegistryProviderConfig;

    const model = adapter.createModel({
      providerId: `fixture-${tc.apiType}`,
      modelId: tc.modelId,
      providerConfig,
      modelConfig: createToolCapableModelConfig(),
      options: { reasoningLevel: "medium", maxOutputTokens: 256 },
    });

    await assert.rejects(async () => {
      for await (const _event of model.streamText({
        messages: [{ role: "user", content: "Synthesize final report." }],
        tools: [sampleTool],
        toolChoice: "none",
      })) {
        // consume until captured 400 error
      }
    });

    assert.equal(bodies.length, 1);
    assert.deepEqual(bodies[0]?.tool_choice, tc.expectedToolChoice);
    assert.equal(Array.isArray(bodies[0]?.tools) ? bodies[0].tools.length : 0, 1);
  }
});
