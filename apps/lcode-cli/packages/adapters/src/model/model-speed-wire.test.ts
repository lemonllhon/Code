import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import test from "node:test";
import { generateText, streamText } from "ai";
import { ModelRetryBudget, runWithModelInvocationContext } from "@lcode/contracts";
import {
  ModelConfig,
  ModelConfigRules,
  ProviderConfigMap,
  ProviderConfigResolver,
  createOpenAICatalogSpeedSpec,
  parseLCodeBuiltinModelConfigRules,
  parseProviderConfig,
  type RegistryModelConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { getHttpResponseStatus } from "./failure-inspection.js";
import { resolveModelSpeedResult } from "./model-speed-observation.js";
import { AiSdkModelAdapter } from "./runner.js";

const source = JSON.parse(await readFile("config/provider/lcode-builtin.json", "utf8"));
const rules = parseLCodeBuiltinModelConfigRules(source.config.modelConfigRules);
const apiTypes = ["openai-chat-completions", "openai-responses", "anthropic-messages"] as const;
type ApiType = (typeof apiTypes)[number];

for (const apiType of apiTypes) {
  for (const streaming of [false, true]) {
    for (const tier of ["fast", "standard", undefined]) {
      test(`${apiType} ${streaming ? "stream" : "generate"}: wire request and served ${tier ?? "unknown"}`, async () => {
        let requests = 0;
        let actualBody: Record<string, unknown> = {};
        let actualHeaders = new Headers();
        const modelId = "test-model";
        const api = { type: apiType, baseUrl: "https://relay.example.test/v1" };
        const config = rules.resolve({
          providerId: "test-relay",
          modelId,
          apiType,
          baseUrl: api.baseUrl,
        });
        const specs = config.optionSpecs!;
        const execution = new AiSdkModelExecution(
          {},
          {
            transport: async (input, init) => {
              requests += 1;
              const request = new Request(input, init);
              actualBody = (await request.json()) as Record<string, unknown>;
              actualHeaders = request.headers;
              return providerResponse(apiType, streaming, tier);
            },
          },
        );
        const binding = execution
          .bindModel({
            providerId: "test-relay",
            modelId,
            providerConfig: parseProviderConfig({
              group: "standard-personal",
              api,
              access: { type: "api-key", apiKey: "test-only" },
            }) as RegistryProviderConfig,
            supportsJsonSchemaOutput: false,
            optionSpecs: {
              reasoningLevel: { map: specs.reasoningLevel!.map! },
              maxOutputTokens: { map: specs.maxOutputTokens!.map! },
              speed: { map: specs.speed!.map! },
            },
          })
          .resolveRequest({
            options: { reasoningLevel: "high", maxOutputTokens: 1024, speed: "fast" },
          });
        const options = { model: binding.model, prompt: "ping", maxRetries: 0 };
        const text = streaming
          ? await streamText(options).text
          : (await generateText(options)).text;
        assert.equal(text, "pong");
        assert.equal(requests, 1, "speed detection must not retry a successful response");
        assert.equal(
          actualBody[apiType === "anthropic-messages" ? "speed" : "service_tier"],
          apiType === "anthropic-messages" ? "fast" : "priority",
        );
        if (apiType === "anthropic-messages")
          assert.match(actualHeaders.get("anthropic-beta") ?? "", /fast-mode-2026-02-01/);
        assert.equal(
          resolveModelSpeedResult(binding.speedObservation!),
          tier === "fast" ? "confirmed" : tier === "standard" ? "downgraded" : "unconfirmed",
        );
      });
    }
  }
}

for (const apiType of apiTypes) {
  for (const streaming of [false, true]) {
    test(`${apiType} ${streaming ? "stream" : "generate"}: rejected fast request uses default once`, async (t) => {
      const fixture = await speedRejectionFixture(t, apiType);
      assert.equal(await fixture.run(streaming), "pong");
      assert.equal(await fixture.run(streaming), "pong");
      const field = apiType === "anthropic-messages" ? "speed" : "service_tier";
      const fast = apiType === "anthropic-messages" ? "fast" : "priority";
      assert.deepEqual(
        fixture.requests.map(({ body }) => body[field]),
        [fast, undefined, fast],
      );
      const [first, second] = fixture.requests;
      assert.deepEqual(
        second!.body,
        Object.fromEntries(Object.entries(first!.body).filter(([key]) => key !== field)),
      );
      if (apiType === "anthropic-messages") {
        assert.match(first!.beta, /fast-mode-2026-02-01/u);
        assert.doesNotMatch(second!.beta, /fast-mode-2026-02-01/u);
      }
      assert.deepEqual(
        fixture.accounted.map(({ speed }) => speed),
        ["fast", "standard", "fast"],
      );
      assert.equal(new Set(fixture.accounted.map(({ id }) => id)).size, 3);
      assert.deepEqual(fixture.fallbacks, [{ from: "fast", to: "standard" }]);
      assert.deepEqual(fixture.completedFallbacks, [{ from: "fast", to: "standard" }]);
    });
  }
}

for (const apiType of ["openai-chat-completions", "openai-responses"] as const) {
  test(`${apiType}: declared Ultra Fast and explicit Default reach the relay`, async (t) => {
    const fixture = await speedRejectionFixture(t, apiType, {
      serviceTiers: ["fast", "ultrafast"],
      selectedSpeed: "ultrafast",
    });
    assert.equal(await fixture.run(true), "pong");
    assert.deepEqual(
      fixture.requests.map(({ body }) => body.service_tier),
      ["ultrafast", "default"],
    );
    assert.deepEqual(fixture.fallbacks, [{ from: "ultrafast", to: "default" }]);
    for (const { body } of fixture.requests) {
      assert.equal((body.reasoning as { effort?: string })?.effort, "high");
    }
  });
}

for (const apiType of ["openai-chat-completions", "openai-responses"] as const) {
  test(`${apiType}: speed-less installed rules still send selected priority and can fall back`, async (t) => {
    const fixture = await speedRejectionFixture(t, apiType, { missingSpeedRules: true });
    assert.equal(await fixture.run(true), "pong");
    assert.deepEqual(
      fixture.requests.map(({ body }) => body.service_tier),
      ["priority", undefined],
    );
    assert.deepEqual(fixture.fallbacks, [{ from: "fast", to: "default" }]);
  });
}

test("explicit output ceiling gives a single retry and respects single-attempt admission", async (t) => {
  for (const streaming of [true, false]) {
    for (const single of [true, false]) {
      const fixture = await speedRejectionFixture(t, "openai-chat-completions", {
        errorMessage: "max_completion_tokens must be at most 512 for this model.",
        rejections: 2,
      });
      const run = () => fixture.run(streaming);
      await assert.rejects(
        single
          ? runWithModelInvocationContext({ modelRetryBudget: ModelRetryBudget.SingleAttempt }, run)
          : run(),
        rejectWithProviderMessage(/max_completion_tokens/u),
      );
      assert.deepEqual(
        fixture.requests.map(({ body }) => body.max_completion_tokens),
        single ? [1024] : [1024, 512],
      );
      assert.deepEqual(
        fixture.accounted.map(({ maxOutputTokens }) => maxOutputTokens),
        single ? [1024] : [1024, 512],
      );
    }
  }
});

test("range errors and single-attempt requests keep the original failure", async (t) => {
  const mismatchedLimit = await speedRejectionFixture(t, "openai-chat-completions", {
    errorMessage: "max_completion_tokens is outside the allowed range",
  });
  await assert.rejects(
    mismatchedLimit.run(false),
    rejectWithProviderMessage(/max_completion_tokens/u),
  );
  assert.equal(mismatchedLimit.requests.length, 1);
  const oneRequest = await speedRejectionFixture(t, "openai-chat-completions");
  await assert.rejects(
    runWithModelInvocationContext({ modelRetryBudget: ModelRetryBudget.SingleAttempt }, () =>
      oneRequest.run(true),
    ),
    rejectWithProviderMessage(/service_tier/u),
  );
  assert.equal(oneRequest.requests.length, 1);
});

test("a tier error outside HTTP validation cannot change the chosen speed", async (t) => {
  const fixture = await speedRejectionFixture(t, "openai-chat-completions", { status: 403 });
  await assert.rejects(fixture.run(true), rejectWithProviderMessage(/service_tier/u, 403));
  assert.deepEqual(
    fixture.accounted.map(({ speed }) => speed),
    ["fast"],
  );
});

test("a tier error after stream output does not replay the request", async (t) => {
  const fixture = await speedRejectionFixture(t, "openai-chat-completions", {
    firstReply: sse([
      { id: "chat-test", choices: [{ index: 0, delta: { role: "assistant", content: "pong" } }] },
      { error: { message: "service_tier must be default" } },
    ]),
  });
  const visible: string[] = [];
  await assert.rejects(fixture.run(true, (text) => visible.push(text)));
  assert.deepEqual(visible, ["pong"]);
  assert.equal(fixture.requests.length, 1);
});

test("structured upstream rejection of priority retries the default", async (t) => {
  const fixture = await speedRejectionFixture(t, "openai-responses", {
    errorMessage: "Unsupported value: 'priority'. Supported values are: 'default'.",
    errorDetails: { code: "unsupported_value", param: "service_tier" },
  });
  assert.equal(await fixture.run(true), "pong");
  assert.deepEqual(fixture.completedFallbacks, [{ from: "fast", to: "standard" }]);
});

test("a rejected default attempt ends the compatibility fallback", async (t) => {
  const fixture = await speedRejectionFixture(t, "openai-chat-completions", { rejections: 2 });
  await assert.rejects(fixture.run(true), rejectWithProviderMessage(/service_tier/u));
  assert.deepEqual(
    fixture.accounted.map(({ speed }) => speed),
    ["fast", "standard"],
  );
  assert.deepEqual(fixture.completedFallbacks, []);
});

function rejectWithProviderMessage(message: RegExp, status = 400) {
  return (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(getHttpResponseStatus(error), status);
    assert.ok(error.cause instanceof Error);
    assert.match(error.cause.message, message);
    return true;
  };
}

async function speedRejectionFixture(
  t: test.TestContext,
  apiType: ApiType,
  options: {
    errorMessage?: string;
    errorDetails?: { code: string; param: string };
    status?: number;
    firstReply?: Response;
    rejections?: number;
    serviceTiers?: readonly string[];
    selectedSpeed?: string;
    missingSpeedRules?: boolean;
  } = {},
) {
  const requests: Array<{ body: Record<string, unknown>; beta: string }> = [];
  const accounted: Array<{
    id: string;
    speed: string | null | undefined;
    maxOutputTokens?: number;
  }> = [];
  const fallbacks: unknown[] = [];
  const completedFallbacks: unknown[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({ body, beta: String(req.headers["anthropic-beta"] ?? "") });
    const reply =
      requests.length <= (options.rejections ?? 1)
        ? (options.firstReply ??
          Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                ...options.errorDetails,
                message:
                  options.errorMessage ??
                  (apiType === "anthropic-messages"
                    ? "speed is not supported for this model"
                    : "service_tier must be default; other service tiers are not supported"),
              },
            },
            { status: options.status ?? 400 },
          ))
        : providerResponse(apiType, body.stream === true, "standard");
    res.writeHead(reply.status, Object.fromEntries(reply.headers));
    res.end(await reply.text());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const providerId = "test-relay";
  const modelId = "test-model";
  const adapter = new AiSdkModelAdapter({ env: {}, retry: { maxAttempts: 1 } });
  t.after(() => adapter.disposeAndWait());
  adapter.setPhysicalRequestAccounting({
    beforeRequest(attempt) {
      accounted.push({
        id: attempt.requestId,
        speed: attempt.selectedSpeed,
        maxOutputTokens: attempt.maxOutputTokens,
      });
    },
    publish(event) {
      if (event.type === "model_retry_scheduled" && event.speedFallback)
        fallbacks.push(event.speedFallback);
      if (event.type === "model_request_completed" && event.speedFallback)
        completedFallbacks.push(event.speedFallback);
    },
  });
  const config = rules.resolve({ providerId, modelId, apiType, baseUrl });
  const providerConfig = parseProviderConfig({
    group: "standard-personal",
    api: { type: apiType, baseUrl },
    access: { type: "api-key", apiKey: "test-only" },
    personalModelIds: [modelId],
  });
  const speed = options.serviceTiers && createOpenAICatalogSpeedSpec(options.serviceTiers, true);
  const modelConfig = speed
    ? config.overlay(ModelConfig.fromData({ optionSpecs: { speed } }))
    : config;
  const activeConfig = modelConfig.toJSON();
  const installedModel =
    options.missingSpeedRules &&
    new ProviderConfigResolver().resolve({
      lcodeBuiltinProviders: ProviderConfigMap.empty(),
      accountProviders: ProviderConfigMap.empty(),
      personalProviders: new ProviderConfigMap([[providerId, providerConfig]]),
      personalModels: ModelConfigRules.empty(),
      lcodeBuiltinModelRules: new ModelConfigRules([
        {
          type: "model",
          modelMatch: ".*",
          config: ModelConfig.fromData({
            ...activeConfig,
            optionSpecs: {
              reasoningLevel: activeConfig.optionSpecs?.reasoningLevel,
              maxOutputTokens: activeConfig.optionSpecs?.maxOutputTokens,
            },
          }),
        },
      ]),
    }).registryProviders[0]?.models[0];
  if (options.missingSpeedRules) assert.ok(installedModel);
  const model = adapter.createModel({
    providerId,
    modelId,
    providerConfig: providerConfig as RegistryProviderConfig,
    modelConfig: (installedModel ? installedModel.config : modelConfig) as RegistryModelConfig,
    options: {
      reasoningLevel: "high",
      maxOutputTokens: 1024,
      speed: options.selectedSpeed ?? "fast",
    },
  });
  const request = { messages: [{ role: "user" as const, content: "ping" }] };
  return {
    requests,
    accounted,
    fallbacks,
    completedFallbacks,
    async run(streaming: boolean, onDelta?: (text: string) => void) {
      if (!streaming) return (await model.generateText(request)).text;
      let output = "";
      for await (const event of model.streamText(request))
        if (event.type === "text_delta") {
          output += event.text;
          onDelta?.(event.text);
        }
      return output;
    },
  };
}

function providerResponse(apiType: ApiType, streaming: boolean, tier?: string): Response {
  const serviceTier = tier === "fast" ? "priority" : tier === "standard" ? "default" : undefined;
  if (apiType === "openai-chat-completions") {
    const base = { id: "chat-test", created: 1, model: "test-model", service_tier: serviceTier };
    return streaming
      ? sse([
          {
            ...base,
            choices: [
              { index: 0, delta: { role: "assistant", content: "pong" }, finish_reason: null },
            ],
          },
          {
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          },
        ])
      : Response.json({
          ...base,
          object: "chat.completion",
          choices: [
            { index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        });
  }
  if (apiType === "openai-responses") {
    const response = {
      id: "resp_test",
      created_at: 1,
      model: "test-model",
      status: "completed",
      service_tier: serviceTier,
      output: [
        {
          type: "message",
          id: "msg_test",
          role: "assistant",
          content: [{ type: "output_text", text: "pong", annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    };
    return streaming
      ? sse([
          {
            type: "response.created",
            response: { ...response, output: [], status: "in_progress", service_tier: "auto" },
          },
          {
            type: "response.output_item.added",
            output_index: 0,
            item: { type: "message", id: "msg_test", role: "assistant", content: [] },
          },
          {
            type: "response.output_text.delta",
            item_id: "msg_test",
            output_index: 0,
            content_index: 0,
            delta: "pong",
          },
          { type: "response.output_item.done", output_index: 0, item: response.output[0] },
          { type: "response.completed", response },
        ])
      : Response.json(response);
  }
  const message = {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "test-model",
    stop_reason: "end_turn",
    stop_sequence: null,
    content: [{ type: "text", text: "pong" }],
    usage: { input_tokens: 1, output_tokens: 1, speed: tier },
  };
  return streaming
    ? sse([
        { type: "message_start", message: { ...message, content: [], stop_reason: null } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "pong" } },
        { type: "content_block_stop", index: 0 },
        {
          type: "message_delta",
          delta: { stop_reason: "end_turn", stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: "message_stop" },
      ])
    : Response.json(message);
}

function sse(events: unknown[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}
