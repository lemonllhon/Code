import { createServer } from "node:http";
import { runWithModelInvocationContext, type ModelStreamEvent } from "@lcode/contracts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  parseLCodeBuiltinModelConfigRules,
  type RegistryModelConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { AiSdkModelAdapter } from "./runner.js";
import { classifyModelFailure } from "./failure-classifier.js";

const fixturePng =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=";

const source = JSON.parse(
  await readFile(resolve(process.cwd(), "config/provider/lcode-builtin.json"), "utf8"),
) as { config: { modelConfigRules: unknown } };
const rules = parseLCodeBuiltinModelConfigRules(source.config.modelConfigRules);

type ApiType = "anthropic-messages" | "openai-chat-completions" | "openai-responses";

function modelConfig(apiType: ApiType, modelId: string, baseUrl = "https://example.test/v1") {
  const config = rules.resolve({
    providerId: "user-custom-provider",
    modelId,
    apiType,
    baseUrl,
  });
  const issues = config.validateComplete();
  assert.deepEqual(issues, []);
  return config;
}

test("custom providers inherit multilevel reasoning and speed from the built-in rules", () => {
  for (const apiType of [
    "anthropic-messages",
    "openai-chat-completions",
    "openai-responses",
  ] as const) {
    const config = modelConfig(apiType, "custom-reasoning-model");
    assert.deepEqual(config.optionSpecs?.reasoningLevel?.values, [
      "disabled",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    assert.deepEqual(config.optionSpecs?.speed?.values, ["standard", "fast"]);
  }
  assert.deepEqual(
    modelConfig("openai-responses", "grok-4.7").optionSpecs?.reasoningLevel?.values,
    ["low", "medium", "high", "xhigh"],
  );
  // 新型号不能落回通用 disabled（映射成 none）；单项/批量检测均取这里的最低项。
  for (const apiType of ["openai-chat-completions", "openai-responses"] as const) {
    for (const modelId of ["gpt-6.1-sol", "openai/gpt-6.1-sol", "gpt-6.1-sol:custom"]) {
      assert.deepEqual(modelConfig(apiType, modelId).optionSpecs?.reasoningLevel?.values, [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
      ]);
    }
    for (const modelId of ["gpt-6.1", "gpt-6.1-luna", "gpt-6.1-solstice"]) {
      assert.equal(
        modelConfig(apiType, modelId).optionSpecs?.reasoningLevel?.values?.[0],
        "disabled",
      );
    }
  }
});

for (const [apiType, expectedField, expectedValue] of [
  ["anthropic-messages", "speed", "fast"],
  ["openai-chat-completions", "service_tier", "priority"],
  ["openai-responses", "service_tier", "priority"],
] as const) {
  test(`${apiType} sends selected speed through the actual adapter fetch`, async () => {
    const config = modelConfig(apiType, "custom-reasoning-model");
    const optionSpecs = config.optionSpecs!;
    let capturedHeader: string | null = null;
    const execution = new AiSdkModelExecution(
      {},
      {
        transport: async (input, init) => {
          const headers = new Headers(input instanceof Request ? input.headers : undefined);
          new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
          capturedHeader = headers.get("anthropic-beta");
          return new Response('{"error":{"message":"intercepted"}}', {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    const binding = execution
      .bindModel({
        providerId: "user-custom-provider",
        modelId: "custom-reasoning-model",
        providerConfig: new ProviderConfig({
          group: "standard-personal",
          access: new ApiKeyAccessConfig({ apiKey: "test-only-key" }),
          api: new ProviderApiConfig({ type: apiType, baseUrl: "https://example.test/v1" }),
        }) as RegistryProviderConfig,
        supportsJsonSchemaOutput: false,
        optionSpecs: {
          reasoningLevel: { map: optionSpecs.reasoningLevel!.map! },
          maxOutputTokens: { map: optionSpecs.maxOutputTokens!.map! },
          speed: { map: optionSpecs.speed!.map! },
        },
      })
      .resolveRequest({
        options: { reasoningLevel: "high", maxOutputTokens: 2048, speed: "fast" },
      });
    const model = binding.model as unknown as { doGenerate(input: never): Promise<unknown> };
    await assert.rejects(
      model.doGenerate({
        prompt: [{ role: "user", content: [{ type: "text", text: "ping" }] }],
        maxOutputTokens: 2048,
        headers: {},
      } as never),
    );
    const body = binding.rawRequestBodyCapture?.body;
    assert.equal(body?.[expectedField], expectedValue);
    assert.equal(
      apiType === "anthropic-messages"
        ? String(capturedHeader).includes("fast-mode-2026-02-01")
        : capturedHeader,
      apiType === "anthropic-messages" ? true : null,
    );
  });

  test(`${apiType} keeps standard requests compatible with default endpoints`, async () => {
    const config = modelConfig(apiType, "custom-reasoning-model");
    const { compileModelOptionMaps } = await import("@lcode/model-option-map");
    const specs = config.optionSpecs!;
    const maps = compileModelOptionMaps({
      reasoningLevel: { map: specs.reasoningLevel!.map! },
      maxOutputTokens: { map: specs.maxOutputTokens!.map! },
      speed: { map: specs.speed!.map! },
    });
    const body = maps.apply(
      { [expectedField]: expectedValue },
      {
        reasoningLevel: "high",
        maxOutputTokens: 2048,
        speed: "standard",
      },
    );
    assert.equal(body[expectedField], undefined);
    if (apiType !== "anthropic-messages") {
      const specs = modelConfig(apiType, "gpt-6.1-sol").optionSpecs!;
      const options = {
        reasoningLevel: specs.reasoningLevel!.values![0]!,
        maxOutputTokens: specs.maxOutputTokens!.max!,
        speed: specs.speed!.values![0]!,
      };
      const maps = compileModelOptionMaps({
        reasoningLevel: { map: specs.reasoningLevel!.map! },
        maxOutputTokens: { map: specs.maxOutputTokens!.map! },
        speed: { map: specs.speed!.map! },
      });
      const probeBody = maps.apply({}, options);
      assert.equal(options.reasoningLevel, "low");
      assert.deepEqual({ ...(probeBody.reasoning as Record<string, unknown>) }, { effort: "low" });
      if (apiType === "openai-chat-completions") assert.equal(probeBody.reasoning_effort, "low");
      assert.equal(probeBody[expectedField], undefined);
    }
  });
}

test("official speed capabilities override protocol defaults without changing relay capabilities", () => {
  // Bug 原因：协议兼容曾被当成快速档能力，导致不支持的官方模型也默认发 fast。
  for (const baseUrl of [
    "https://api.z.ai/api/anthropic",
    "https://open.bigmodel.cn/api/paas/v4",
    "https://api.moonshot.cn/anthropic",
    "https://api.minimaxi.com/anthropic",
    "https://api.deepseek.com/anthropic",
    "https://dashscope.aliyuncs.com/apps/anthropic",
    "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    "https://api.xiaomimimo.com/anthropic",
  ]) {
    for (const apiType of ["anthropic-messages", "openai-chat-completions"] as const) {
      assert.deepEqual(
        modelConfig(apiType, "custom-model", baseUrl).optionSpecs?.speed?.values,
        ["standard"],
        baseUrl,
      );
    }
  }
  for (const modelId of ["claude-opus-4-8", "claude-opus-5", "claude-opus-5-5-20260901"]) {
    assert.deepEqual(
      modelConfig("anthropic-messages", modelId, "https://api.anthropic.com/v1/").optionSpecs?.speed
        ?.values,
      ["standard", "fast"],
    );
  }
  for (const modelId of [
    "claude-opus-4-6",
    "claude-opus-4-7",
    "claude-sonnet-4-6",
    "claude-opus-5-6",
  ]) {
    assert.deepEqual(
      modelConfig("anthropic-messages", modelId, "https://api.anthropic.com/v1").optionSpecs?.speed
        ?.values,
      ["standard"],
    );
  }
  assert.deepEqual(
    modelConfig("anthropic-messages", "claude-opus-4-6").optionSpecs?.speed?.values,
    ["standard", "fast"],
  );
  assert.deepEqual(
    modelConfig("openai-responses", "gpt-6.1-sol", "https://api.openai.com.relay.test/v1")
      .optionSpecs?.speed?.values,
    ["standard", "fast"],
  );
});

test("official service tiers use each vendor's wire values", async () => {
  const { compileModelOptionMaps } = await import("@lcode/model-option-map");
  for (const [apiType, modelId, baseUrl, fast, standard] of [
    ["openai-responses", "gpt-6.1-sol", "https://api.openai.com/v1", "priority", "default"],
    ["openai-chat-completions", "gpt-6.1-sol", "https://api.openai.com/v1/", "priority", "default"],
    ["openai-responses", "grok-4.7", "https://api.x.ai/v1", "priority", undefined],
    [
      "openai-chat-completions",
      "gemini-3.8-flash",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "priority",
      undefined,
    ],
    [
      "openai-chat-completions",
      "openai/gpt-oss-120b",
      "https://api.groq.com/openai/v1",
      "performance",
      "on_demand",
    ],
  ] as const) {
    const specs = modelConfig(apiType, modelId, baseUrl).optionSpecs!;
    const maps = compileModelOptionMaps({
      reasoningLevel: { map: specs.reasoningLevel!.map! },
      maxOutputTokens: { map: specs.maxOutputTokens!.map! },
      speed: { map: specs.speed!.map! },
    });
    for (const [speed, expected] of [
      ["fast", fast],
      ["standard", standard],
    ] as const) {
      assert.equal(
        maps.apply(
          {},
          {
            reasoningLevel: specs.reasoningLevel!.values![0]!,
            maxOutputTokens: 1024,
            speed,
          },
        ).service_tier,
        expected,
        baseUrl,
      );
    }
  }
});

test("Groq limits performance to supported models and OpenAI excludes fine-tuning", () => {
  for (const modelId of ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.3-70b-versatile"]) {
    assert.deepEqual(
      modelConfig("openai-chat-completions", modelId, "https://api.groq.com/openai/v1").optionSpecs
        ?.speed?.values,
      ["standard", "fast"],
    );
  }
  assert.deepEqual(
    modelConfig("openai-chat-completions", "llama-3.1-8b-instant", "https://api.groq.com/openai/v1")
      .optionSpecs?.speed?.values,
    ["standard"],
  );
  assert.deepEqual(
    modelConfig("openai-responses", "ft:gpt-4.1:example:custom:id", "https://api.openai.com/v1")
      .optionSpecs?.speed?.values,
    ["standard"],
  );
});

test("Images-only models reject both chat request entry points before SDK execution", async () => {
  let sdkCalls = 0;
  const adapter = new AiSdkModelAdapter({
    runtime: {
      async generateText() {
        sdkCalls++;
        throw new Error("SDK called");
      },
      streamText() {
        sdkCalls++;
        throw new Error("SDK called");
      },
    },
    retry: { maxAttempts: 3, baseDelayMs: 0 },
  });
  const isLocalRejection = (error: unknown) => {
    const failure = classifyModelFailure(error);
    assert.equal(failure.code, "invalid_model_request");
    assert.equal(failure.reason, "invalid_request");
    assert.equal(failure.retryable, false);
    assert.match(failure.message, /switch to a chat model.*image_generation/iu);
    return true;
  };
  for (const apiType of ["openai-chat-completions", "openai-responses"] as const) {
    const providerConfig = new ProviderConfig({
      group: "standard-personal",
      access: new ApiKeyAccessConfig({ apiKey: "test-only-key" }),
      api: new ProviderApiConfig({ type: apiType, baseUrl: "https://example.test/v1" }),
    }) as RegistryProviderConfig;
    for (const id of ["gpt-image-2", "gpt-image-2.5", "gpt-image-1.5", "openai/gpt-image-1-mini"]) {
      const config = modelConfig(apiType, id) as RegistryModelConfig;
      const model = adapter.createModel({
        providerId: "user-custom-provider",
        modelId: id,
        providerConfig,
        modelConfig: config,
      });
      const request = {
        messages: [],
        options: {
          maxOutputTokens: 256,
          reasoningLevel: config.optionSpecs.reasoningLevel.values[0],
          speed: config.optionSpecs.speed?.values[0],
        },
      };
      await assert.rejects(() => model.generateText(request), isLocalRejection);
      await assert.rejects(async () => {
        for await (const event of model.streamText(request)) {
          assert.fail(`Unexpected model stream event: ${event.type}`);
        }
      }, isLocalRejection);
    }
  }
  assert.equal(sdkCalls, 0);
});

test("explicit GPT Image turn sends only its prompt to Images and returns an image result", async (t) => {
  const requests: { url: string | undefined; body: unknown }[] = [];
  let fail = false;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    response.setHeader("content-type", "application/json");
    if (fail) {
      response.statusCode = 503;
      response.end(JSON.stringify({ error: { message: "Unavailable" } }));
      return;
    }
    response.end(JSON.stringify({ created: 1, data: [{ b64_json: fixturePng }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const apiType = "openai-chat-completions";
  const config = modelConfig(apiType, "gpt-image-2") as RegistryModelConfig;
  const adapter = new AiSdkModelAdapter({ retry: { maxAttempts: 3, baseDelayMs: 0 } });
  const model = adapter.createModel({
    providerId: "user-custom-provider",
    modelId: "gpt-image-2",
    modelConfig: config,
    providerConfig: new ProviderConfig({
      group: "standard-personal",
      access: new ApiKeyAccessConfig({ apiKey: "test-only-key" }),
      api: new ProviderApiConfig({
        type: apiType,
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
      }),
    }) as RegistryProviderConfig,
  });
  const request = {
    messages: [{ role: "user" as const, content: "private conversation history" }],
    options: {
      maxOutputTokens: 256,
      reasoningLevel: config.optionSpecs.reasoningLevel.values[0],
      speed: config.optionSpecs.speed?.values[0],
    },
  };
  const generateImage = () =>
    runWithModelInvocationContext({ imageGenerationPrompt: "Draw a puppy" }, async () => {
      const result: ModelStreamEvent[] = [];
      for await (const event of model.streamText(request)) result.push(event);
      return result;
    });
  const events = await generateImage();
  assert.deepEqual(requests, [
    {
      url: "/v1/images/generations",
      body: { model: "gpt-image-2", prompt: "Draw a puppy", n: 1 },
    },
  ]);
  const image = events.find((event) => event.type === "provider_image_result");
  assert.deepEqual(image?.output, { result: fixturePng });

  fail = true;
  await assert.rejects(generateImage, /Image generation could not be confirmed/);
  assert.equal(requests.length, 2);
});

test("OAuth Responses image capability is opt-in and passes only the explicit prompt through the SDK", async (t) => {
  const { ModelConfig, OAuthAccountAccessConfig, serializeRegistryModelConfig } =
    await import("@lcode/provider");
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    requests.push(body);
    const item = {
      id: "ig_1",
      type: "image_generation_call",
      status: "completed",
      result: fixturePng,
    };
    const events = [
      {
        type: "response.created",
        response: { id: "resp_1", created_at: 1, model: "gpt-image-2", status: "in_progress" },
      },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, status: "in_progress", result: null },
      },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          created_at: 1,
          model: "gpt-image-2",
          status: "completed",
          output: [item],
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      },
    ];
    response.setHeader("content-type", "text/event-stream");
    response.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = new AiSdkModelAdapter({ retry: { maxAttempts: 1 } });
  t.after(() => adapter.dispose());
  const makeModel = (enabled: boolean) => {
    const cfg = modelConfig("openai-responses", "gpt-image-2").overlay(
      ModelConfig.fromData({ properties: { supportsResponsesImageGeneration: enabled } }),
    ) as RegistryModelConfig;
    assert.equal(
      serializeRegistryModelConfig(cfg).properties.supportsResponsesImageGeneration,
      enabled,
    );
    return adapter.createModel({
      providerId: "oauth:synthetic",
      modelId: "gpt-image-2",
      modelConfig: cfg,
      providerConfig: new ProviderConfig({
        group: "standard-personal",
        access: new OAuthAccountAccessConfig({ channelId: "synthetic" }),
        api: new ProviderApiConfig({
          type: "openai-responses",
          baseUrl: "https://oauth.invalid/v1",
        }),
      }) as RegistryProviderConfig,
      options: {
        maxOutputTokens: 256,
        reasoningLevel: cfg.optionSpecs.reasoningLevel.values[0],
        speed: cfg.optionSpecs.speed?.values[0],
      },
    });
  };
  const run = (enabled: boolean, prompt?: string) =>
    runWithModelInvocationContext(
      {
        imageGenerationPrompt: prompt,
        refreshRuntimeHeadersBeforeAttempt: async () => ({
          headersApplied: true,
          requestAuth: {
            baseURL: `http://127.0.0.1:${address.port}/v1`,
            apiKey: "fixture",
            protocol: "openai-responses",
          },
        }),
      },
      async () => {
        const events: ModelStreamEvent[] = [];
        for await (const event of makeModel(enabled).streamText({
          messages: [{ role: "user", content: "private conversation history" }],
        }))
          events.push(event);
        return events;
      },
    );
  await assert.rejects(run(false, "Draw a puppy"), /requires the Images API/);
  await assert.rejects(run(true), /requires the Images API/);
  const events = await run(true, "Draw a puppy");
  assert.equal(requests.length, 1);
  assert.match(requests[0]!, /Draw a puppy/);
  assert.doesNotMatch(requests[0]!, /private conversation history/);
  assert.deepEqual(events.find((e) => e.type === "provider_image_result")?.output, {
    result: fixturePng,
  });
});

test("Responses streaming requests forward the requested JSON Schema", async (t) => {
  const { OAuthAccountAccessConfig, ModelConfig } = await import("@lcode/provider");
  const schema = {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  } as const;
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    requests.push(body);
    const message = {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [],
      status: "in_progress",
    };
    const events = [
      {
        type: "response.created",
        response: { id: "resp_1", model: "fixture", created_at: 1, status: "in_progress" },
      },
      { type: "response.output_item.added", output_index: 0, item: message },
      {
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        delta: '{"ok":true}',
      },
      {
        type: "response.output_item.done",
        output_index: 0,
        item: {
          ...message,
          status: "completed",
          content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }],
        },
      },
      {
        type: "response.completed",
        response: {
          id: "resp_1",
          model: "fixture",
          created_at: 1,
          status: "completed",
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
      },
    ];
    res.setHeader("content-type", "text/event-stream");
    res.end(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const adapter = new AiSdkModelAdapter({ retry: { maxAttempts: 1 } });
  t.after(() => adapter.dispose());
  const cfg = modelConfig("openai-responses", "fixture").overlay(
    ModelConfig.fromData({ properties: { supportsJsonSchemaOutput: true } }),
  ) as RegistryModelConfig;
  const model = adapter.createModel({
    providerId: "oauth:synthetic",
    modelId: "fixture",
    modelConfig: cfg,
    providerConfig: new ProviderConfig({
      group: "standard-personal",
      access: new OAuthAccountAccessConfig({ channelId: "synthetic" }),
      api: new ProviderApiConfig({ type: "openai-responses", baseUrl: "https://oauth.invalid/v1" }),
    }) as RegistryProviderConfig,
    options: {
      maxOutputTokens: 256,
      reasoningLevel: cfg.optionSpecs.reasoningLevel.values[0],
      speed: cfg.optionSpecs.speed?.values[0],
    },
  });
  await runWithModelInvocationContext(
    {
      refreshRuntimeHeadersBeforeAttempt: async () => ({
        headersApplied: true,
        requestAuth: {
          baseURL: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          protocol: "openai-responses",
        },
      }),
    },
    async () => {
      const request = {
        messages: [{ role: "user" as const, content: "check" }],
        responseJsonSchema: { ...schema, required: ["ok"] },
      };
      const events = [];
      for await (const event of model.streamText(request)) events.push(event);
      assert.ok(events.some((event) => event.type === "text_delta"));
      assert.equal((await model.generateText(request)).text, '{"ok":true}');
    },
  );
  assert.equal(requests.length, 2);
  for (const body of requests) assert.deepEqual(JSON.parse(body).text?.format?.schema, schema);
});
