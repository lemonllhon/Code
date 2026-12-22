import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LspInputJsonSchema, LspInputSchema } from "@lcode/contracts";
import { parseProviderConfig, type RegistryProviderConfig } from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { defaultRuntime, type AiSdkStreamTextOptions } from "./runner-runtime.js";
import { runStreamText } from "./runner-stream.js";

const flash = "workbuddy/deepseek-v4.1-flash";
const maxOutputTokens = 32000;

for (const [type, budget, modelId] of [
  ["anthropic-messages", "max_tokens", flash],
  ["anthropic-messages", "max_tokens", flash + "-sg"],
  ["openai-chat-completions", "max_completion_tokens", "workbuddy-ai/deepseek-v4.1-flash-sg"],
  ["openai-responses", "max_output_tokens", flash],
] as const) {
  for (const streaming of [false, true]) {
    test(`${type} ${modelId} projects the LSP schema on the wire, stream=${streaming}`, async (t) => {
      const original = structuredClone(LspInputJsonSchema);
      const posts: Request[] = [];
      const baseDir = await mkdtemp(join(tmpdir(), "lcode-workbuddy-flash-"));
      t.after(() => rm(baseDir, { recursive: true, force: true }));
      const execution = new AiSdkModelExecution(
        {},
        {
          transport: async (input, init) => {
            posts.push(new Request(input, init));
            return Response.json(
              {
                type: "error",
                error: {
                  type: "invalid_request_error",
                  message: "Invalid request parameters (11133)",
                },
              },
              { status: 400 },
            );
          },
        },
      );
      t.after(() => execution.disposeAndWait());
      const bound = execution.bindModel({
        providerId: "fixture-gateway",
        modelId,
        providerConfig: parseProviderConfig({
          group: "standard-personal",
          api: { type, baseUrl: "https://fixture.invalid/v1" },
          access: { type: "api-key", apiKey: "fixture-only" },
        }) as RegistryProviderConfig,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: { map: "{}" },
          maxOutputTokens: { map: `{'${budget}': maxOutputTokens}` },
        },
      });
      const resolved = {
        ...bound.resolveRequest({ options: { reasoningLevel: "high", maxOutputTokens } }),
        properties: {
          contextWindow: 1000000,
          requiresMfjsToolSchema: false,
          inputFormat: {
            supportsText: true,
            supportsImage: true,
            supportsVideo: false,
            supportsPdf: false,
            supportsAudio: false,
          },
          outputFormat: { supportsText: true },
          supportsToolCall: true,
          supportsJsonSchemaOutput: false,
          supportsNativeWebSearch: false,
          supportsMidConversationSystem: false,
        },
      };
      const input = {
        env: { LCODE_RUNTIME_ENV: "test", LCODE_DATA_BASE_DIR: baseDir },
        modelIoFullRetentionEnabled: false,
        resolved,
        resolveModel: () => resolved,
        runtime: {
          ...defaultRuntime,
          streamText: (options: AiSdkStreamTextOptions) =>
            defaultRuntime.streamText({ ...options, onError: () => {} }),
        },
        retry: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
        request: {
          messages: [{ role: "user" as const, content: "fixture" }],
          tools: [{ name: "LSP", inputSchema: LspInputJsonSchema }],
          maxOutputTokens,
        },
      };
      await assert.rejects(async () => {
        if (!streaming) return runGenerateText(input);
        for await (const event of runStreamText({ ...input, streamIdleTimeoutMs: 5000 })) {
          if (event.type === "error") throw event.error;
        }
      }, /11133/);
      assert.equal(posts.length, 1);
      const body = await posts[0]!.json();
      assert.equal(body.model, modelId);
      assert.equal(body[budget], maxOutputTokens);
      assert.equal(body.tools.length, 1);
      const tool = type === "openai-chat-completions" ? body.tools[0].function : body.tools[0];
      assert.equal(tool.name, "LSP");
      const schema = type === "anthropic-messages" ? tool.input_schema : tool.parameters;
      const field = schema.properties.new_name;
      assert.equal(field.pattern, undefined);
      assert.match(field.description, /Unicode identifier/);
      assert.equal(field.maxLength, 128);
      assert.deepEqual(LspInputJsonSchema, original);
    });
  }
}

test("WorkBuddy projection leaves runtime rename validation intact", () => {
  const rename = { operation: "previewRename", file_path: "file.ts", line: 1, character: 1 };
  assert.equal(LspInputSchema.safeParse({ ...rename, new_name: "计数_2" }).success, true);
  assert.equal(LspInputSchema.safeParse({ ...rename, new_name: "2invalid" }).success, false);
});
