import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type ModelNetworkStatusEvent } from "@lcode/contracts";
import { createProviderBusinessErrorFetch } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";

for (const mode of ["generate", "stream"] as const)
  for (const { providerId, terminal } of [
    { providerId: "oauth:workbuddy", terminal: true },
    { providerId: "oauth:workbuddy-ai", terminal: true },
    { providerId: "oauth:workbuddy", terminal: false },
    { providerId: "oauth:workbuddy-ai", terminal: false },
  ]) {
    test(
      `${mode}: real HTTP ${providerId} ${terminal ? "6004 stops after one POST" : "ordinary 429 recovers"}`,
      { timeout: 10_000 },
      async (t) => {
        let posts = 0;
        const statuses: ModelNetworkStatusEvent[] = [];
        const server = createServer(async (request, response) => {
          for await (const _chunk of request) {
            /* consume synthetic input */
          }
          posts++;
          if (posts === 1 || terminal) {
            response.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
            response.end(
              JSON.stringify({
                error: {
                  code: terminal ? 6004 : "rate_limit_exceeded",
                  message: "synthetic limit",
                },
              }),
            );
          } else if (mode === "generate") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(
              JSON.stringify({
                id: "fixture",
                choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
              }),
            );
          } else {
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(
              'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\ndata: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            );
          }
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        t.after(async () => {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        });
        const address = server.address();
        assert.ok(address && typeof address === "object");
        const provider = createOpenAICompatible({
          name: "fixture",
          baseURL: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          fetch: createProviderBusinessErrorFetch({
            providerId,
            providerKind: "openai-compatible",
            fetch,
          }),
        });
        const resolved = {
          model: provider.chatModel("fixture"),
          modelId: "fixture",
          providerId,
          providerKind: "openai-compatible",
          properties: {
            contextWindow: 1024,
            inputFormat: { text: true },
            outputFormat: { text: true },
          },
        } as unknown as ResolvedAiSdkModel;
        const input = {
          env: { LCODE_RUNTIME_ENV: "test" },
          modelIoFullRetentionEnabled: false,
          streamIdleTimeoutMs: 1000,
          resolved,
          resolveModel: () => resolved,
          runtime: defaultRuntime,
          retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
          request: {
            messages: [{ role: "user" as const, content: "fixture" }],
            maxOutputTokens: 16,
          },
          statusSink: {
            publish: (event: ModelNetworkStatusEvent) => {
              statuses.push(event);
            },
          },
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
        if (terminal) {
          await assert.rejects(run);
          assert.equal(posts, 1);
          assert.equal(
            statuses.some((event) => event.type === "model_retry_scheduled"),
            false,
          );
        } else {
          assert.equal(await run(), "ok");
          assert.equal(posts, 2);
        }
      },
    );
  }
