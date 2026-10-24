import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  ModelFailureReason,
  ModelRetryReason,
  type ModelNetworkStatusEvent,
} from "@lcode/contracts";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";

for (const mode of ["generate", "stream"] as const)
  for (const scenario of ["recover", "budget", "cancel", "terminal"] as const)
    test(
      `${mode}: OAuth quota recovery uses the original retry wait, budget and cancellation (${scenario})`,
      { timeout: 8000 },
      async () => {
        let requests = 0,
          modelPosts = 0,
          failureFeedback = 0,
          tickets = 0;
        const controller = new AbortController();
        const events: ModelNetworkStatusEvent[] = [];
        const provider = createOpenAICompatible({
          name: "fixture",
          baseURL: "https://fixture.invalid/v1",
          apiKey: "fixture-only",
          fetch: async () => {
            requests++;
            if (requests === 1) {
              const code = scenario === "terminal" ? "reserve-unverifiable" : "route-cooling";
              // Host 的拒绝发生在模型派发前；保留完整 HTTP 元数据，不能计成厂商失败或丢掉恢复时间。
              return Response.json(
                {
                  error: {
                    code,
                    type: "routing_error",
                    message: code,
                    retryable: scenario !== "terminal",
                    routing: {
                      code,
                      scope: "account",
                      phase: "admission",
                      dispatch: "unsent",
                      ...(scenario === "terminal"
                        ? {}
                        : { recoveryState: "cooling", retryAt: Date.now() + 1000 }),
                    },
                  },
                },
                {
                  status: scenario === "terminal" ? 409 : 503,
                  headers: { "retry-after": "1", "x-zcode-routing-reason": code },
                },
              );
            }
            modelPosts++;
            return mode === "generate"
              ? Response.json({
                  id: "fixture",
                  choices: [
                    { message: { role: "assistant", content: "recovered" }, finish_reason: "stop" },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                })
              : new Response(
                  'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"recovered"},"finish_reason":null}]}\n\ndata: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
                  { headers: { "content-type": "text/event-stream" } },
                );
          },
        });
        const resolved = {
          providerId: "oauth:fixture",
          modelId: "fixture",
          providerKind: "openai-compatible",
          model: provider.chatModel("fixture"),
          properties: {
            contextWindow: 1024,
            inputFormat: { text: true },
            outputFormat: { text: true },
          },
          observeRoutingFailure: async () => {
            failureFeedback++;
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
          runtime: defaultRuntime,
          retry: {
            maxAttempts: scenario === "budget" ? 1 : 2,
            baseDelayMs: 0,
            maxDelayMs: 0,
            backoffFactor: 1,
            jitter: false,
          },
          request: {
            messages: [{ role: "user" as const, content: "fixture" }],
            maxOutputTokens: 16,
            abortSignal: controller.signal,
          },
          statusSink: {
            publish: (event: ModelNetworkStatusEvent) => {
              events.push(event);
              if (scenario === "cancel" && event.type === "model_retry_scheduled")
                controller.abort();
            },
          },
          streamIdleTimeoutMs: 1000,
        };
        const run = async () => {
          if (mode === "generate") return (await runGenerateText(input)).text;
          let text = "";
          for await (const event of runStreamText(input)) {
            if (event.type === "text_delta") text += event.text;
            if (event.type === "error") throw event.error;
          }
          return text;
        };
        if (scenario === "recover") {
          assert.equal(await run(), "recovered");
          assert.equal(requests, 2);
          assert.equal(modelPosts, 1);
          assert.equal(tickets, 2, "each retry resolves a new request capability");
          assert.ok(
            events.some(
              (e) =>
                e.type === "model_retry_scheduled" && e.reason === ModelRetryReason.RouteCooling,
            ),
          );
        } else {
          await assert.rejects(run);
          assert.equal(requests, 1);
          assert.equal(modelPosts, 0);
        }
        if (scenario === "cancel")
          assert.equal(
            events.filter(
              (e) => e.type === "model_request_failed" && e.reason === ModelFailureReason.Cancelled,
            ).length,
            1,
          );
        assert.equal(
          failureFeedback,
          0,
          "unsent local rejection never becomes unconfirmed provider feedback",
        );
      },
    );
