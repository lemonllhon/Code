import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import { classifyModelFailure } from "./failure-classifier.js";
import { routingFailure } from "./routing-feedback.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";
import { createProviderBusinessErrorFetch } from "./model-execution.js";

test("only Host-attributed Codex 402 is retryable; feedback never releases committed or cancelled work", () => {
  for (const marked of [true, false]) {
    const headers: Record<string, string> = marked
      ? {
          "x-lcode-credit-exhausted": "codex",
          "x-lcode-rate-limit-scope": "key",
          "retry-after": "18000",
        }
      : {};
    const failure = classifyModelFailure({
      statusCode: 402,
      responseHeaders: headers,
      data: { error: { code: "insufficient_quota", message: "fixture" } },
    });
    assert.equal(failure.retryable, marked);
    if (marked) assert.equal(failure.retryAfterMs, 0);
    const usage = routingFailure(402, headers);
    assert.equal(usage.replaySafeFailure, marked);
    assert.equal(routingFailure(402, headers, true).replaySafeFailure, false);
    assert.equal(routingFailure(402, headers, false, true).replaySafeFailure, false);
  }
});

for (const mode of ["generate", "stream"] as const)
  test(
    `${mode}: Codex 402 replans inside the original budget and preserves effort, speed and source history`,
    { timeout: 3000 },
    async () => {
      let posts = 0,
        feedback = 0,
        tickets = 0;
      const options: unknown[] = [];
      const messages = [
        { role: "user" as const, content: "Keep the original instruction and history." },
      ];
      const before = JSON.stringify(messages);
      const provider = createOpenAICompatible({
        name: "fixture",
        baseURL: "https://fixture.invalid",
        apiKey: "fixture",
        fetch: createProviderBusinessErrorFetch({
          providerId: "oauth:codex",
          providerKind: "openai-compatible",
          localRouting: true,
          fetch: async () => {
            posts++;
            if (posts === 1)
              return Response.json(
                { error: { code: "insufficient_quota", message: "fixture exhausted" } },
                {
                  status: 402,
                  headers: {
                    "x-lcode-credit-exhausted": "codex",
                    "x-lcode-rate-limit-scope": "key",
                    "retry-after": "18000",
                  },
                },
              );
            return mode === "generate"
              ? Response.json({
                  id: "fixture",
                  choices: [
                    { message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                })
              : new Response(
                  'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\ndata: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                  { headers: { "content-type": "text/event-stream" } },
                );
          },
        }),
      });
      const resolved = {
        providerId: "oauth:codex",
        modelId: "fixture",
        providerKind: "openai-compatible",
        model: provider.chatModel("fixture"),
        providerOptions: { fixture: { reasoningEffort: "low" } },
        properties: {
          contextWindow: 1024,
          inputFormat: { text: true },
          outputFormat: { text: true },
        },
        observeRoutingFailure: async () => {
          feedback++;
        },
      } as unknown as ResolvedAiSdkModel;
      const input = {
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        resolved,
        resolveModel: () => {
          tickets++;
          return resolved;
        },
        runtime: {
          ...defaultRuntime,
          generateText: ((opts) => {
            options.push(structuredClone(opts.providerOptions));
            return defaultRuntime.generateText(opts);
          }) as typeof defaultRuntime.generateText,
          streamText: ((opts) => {
            options.push(structuredClone(opts.providerOptions));
            return defaultRuntime.streamText(opts);
          }) as typeof defaultRuntime.streamText,
        },
        retry: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
        request: {
          messages,
          maxOutputTokens: 16,
          providerOptions: { fixture: { reasoningEffort: "high", serviceTier: "priority" } },
        },
        streamIdleTimeoutMs: 1000,
      };
      let text = "";
      if (mode === "generate") text = (await runGenerateText(input)).text;
      else
        for await (const event of runStreamText(input)) {
          if (event.type === "text_delta") text += event.text;
          if (event.type === "error") throw event.error;
        }
      assert.equal(text, "ok");
      assert.equal(posts, 2);
      assert.equal(tickets, 2);
      assert.equal(feedback, 1);
      assert.deepEqual(options, [input.request.providerOptions, input.request.providerOptions]);
      assert.equal(JSON.stringify(messages), before);
    },
  );

for (const [label, status, body] of [
  ["non-Codex 402", 402, { error: { code: "credit_balance_exhausted", message: "no credits" } }],
  ["OAuth 401", 401, { error: { code: "invalid_api_key", message: "token revoked" } }],
  ["ZCode 1113", 429, { error: { code: "1113", message: "套餐额度不足" } }],
  [
    "Copilot modelRefused 400",
    400,
    { error: { code: "model_not_supported", message: "model refused" } },
  ],
] as const)
  for (const mode of ["generate", "stream"] as const)
    test(
      `${mode}: Host-verified ${label} failover header retries immediately on alternate OAuth account`,
      { timeout: 3000 },
      async () => {
        let posts = 0,
          feedback = 0;
        const usages: unknown[] = [];
        const provider = createOpenAICompatible({
          name: "fixture",
          baseURL: "https://fixture.invalid",
          apiKey: "fixture",
          fetch: createProviderBusinessErrorFetch({
            providerId: "oauth:minimax",
            providerKind: "openai-compatible",
            localRouting: true,
            fetch: async () => {
              posts++;
              if (posts === 1) {
                return Response.json(body, {
                  status,
                  headers: {
                    [PROVIDER_ROUTING_FAILOVER_HEADER]: "account",
                    "x-lcode-rate-limit-scope": "key",
                  },
                });
              }
              return mode === "generate"
                ? Response.json({
                    id: "fixture",
                    choices: [
                      { message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
                    ],
                    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                  })
                : new Response(
                    'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\ndata: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                    { headers: { "content-type": "text/event-stream" } },
                  );
            },
          }),
        });
        const resolved = {
          providerId: "oauth:minimax",
          modelId: "fixture",
          providerKind: "openai-compatible",
          model: provider.chatModel("fixture"),
          properties: {
            contextWindow: 1024,
            inputFormat: { text: true },
            outputFormat: { text: true },
          },
          observeRoutingFailure: async (
            s: number | undefined,
            h: Record<string, string> | undefined,
          ) => {
            feedback++;
            usages.push(routingFailure(s, h));
          },
        } as unknown as ResolvedAiSdkModel;
        const input = {
          env: { LCODE_RUNTIME_ENV: "test" },
          modelIoFullRetentionEnabled: false,
          resolved,
          resolveModel: () => resolved,
          runtime: defaultRuntime,
          retry: { maxAttempts: 2, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
          request: { messages: [{ role: "user" as const, content: "hi" }], maxOutputTokens: 16 },
          streamIdleTimeoutMs: 1000,
        };
        let text = "";
        if (mode === "generate") text = (await runGenerateText(input)).text;
        else
          for await (const event of runStreamText(input)) {
            if (event.type === "text_delta") text += event.text;
            if (event.type === "error") throw event.error;
          }
        assert.equal(text, "ok");
        assert.equal(posts, 2);
        assert.equal(feedback, 1);
        assert.equal((usages[0] as { replaySafeFailure?: boolean }).replaySafeFailure, true);
      },
    );

test("untrusted non-localRouting provider cannot spoof x-lcode-routing-failover to force retries", async () => {
  let posts = 0;
  const provider = createOpenAICompatible({
    name: "fixture",
    baseURL: "https://external.invalid",
    apiKey: "fixture",
    fetch: createProviderBusinessErrorFetch({
      providerId: "custom-api",
      providerKind: "openai-compatible",
      localRouting: false,
      fetch: async () => {
        posts++;
        return Response.json(
          { error: { code: "insufficient_quota", message: "no credits" } },
          { status: 402, headers: { [PROVIDER_ROUTING_FAILOVER_HEADER]: "account" } },
        );
      },
    }),
  });
  const resolved = {
    providerId: "custom-api",
    modelId: "fixture",
    providerKind: "openai-compatible",
    model: provider.chatModel("fixture"),
    properties: { contextWindow: 1024, inputFormat: { text: true }, outputFormat: { text: true } },
  } as unknown as ResolvedAiSdkModel;
  await assert.rejects(() =>
    runGenerateText({
      env: { LCODE_RUNTIME_ENV: "test" },
      modelIoFullRetentionEnabled: false,
      resolved,
      resolveModel: () => resolved,
      runtime: defaultRuntime,
      retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
      request: { messages: [{ role: "user" as const, content: "hi" }], maxOutputTokens: 16 },
    }),
  );
  assert.equal(posts, 1);
});
