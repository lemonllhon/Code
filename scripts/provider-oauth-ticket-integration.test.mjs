import assert from "node:assert/strict";
import test from "node:test";
import {
  createRegistryProviderConfig,
  parseProviderConfig,
} from "../packages/provider/src/index.ts";
import { AiSdkModelExecution } from "../apps/lcode-cli/packages/adapters/src/model/model-execution.ts";
import { runGenerateText } from "../apps/lcode-cli/packages/adapters/src/model/runner-generate.ts";
import { runStreamText } from "../apps/lcode-cli/packages/adapters/src/model/runner-stream.ts";
import { defaultRuntime } from "../apps/lcode-cli/packages/adapters/src/model/runner-runtime.ts";
import { quotaRoutingFixture } from "../packages/services/src/domains/providers/testing/providerAccountQuotaRefresh.fixture.ts";

const sse =
  [
    'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"completed"},"finish_reason":null}]}',
    'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "data: [DONE]",
  ].join("\n\n") + "\n\n";
const protocol = "openai-chat-completions";

for (const mode of ["generate", "stream"]) {
  test(`OAuth ${mode}: Runner continues the same turn through a verified account handoff without user retry`, async (t) => {
    const channel = "copilot";
    const modelId = "fixture-model";
    const f = await quotaRoutingFixture(t, protocol, 2, channel, modelId, "unknown");
    f.setResponse(() =>
      f.posts.length === 2
        ? Response.json(
            { error: { code: "insufficient_quota", message: "Account exhausted" } },
            { status: 402 },
          )
        : new Response(sse, { headers: { "content-type": "text/event-stream" } }),
    );
    const execution = new AiSdkModelExecution({ env: {} });
    t.after(() => execution.disposeAndWait());
    const cfg = createRegistryProviderConfig(
      parseProviderConfig({
        group: "standard-personal",
        access: { type: "oauth-account", channelId: channel },
        api: { type: protocol, baseUrl: "https://fixture.invalid/v1" },
      }),
    );
    assert.ok(cfg.ok);
    const binding = execution.bindModel({
      providerId: `oauth:${channel}`,
      modelId,
      providerConfig: cfg.config,
      supportsJsonSchemaOutput: false,
      optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
    });
    const resolveModel = (requestAuth) => ({
      ...binding.resolveRequest({
        options: { reasoningLevel: "off", maxOutputTokens: 16 },
        requestAuth,
      }),
      properties: { contextWindow: 4096 },
    });
    let issued = 0;
    async function run(content) {
      const input = {
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        resolved: resolveModel(),
        resolveModel,
        runtime: defaultRuntime,
        retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
        request: {
          messages: [{ role: "user", content }],
          maxOutputTokens: 16,
          refreshRuntimeHeadersBeforeAttempt: async () => ({
            headersApplied: true,
            requestAuth: await f.service.resolveRequestAuth(channel, modelId, protocol, "session", {
              capability: "single-attempt-routing-v1",
              workspaceKey: "workspace",
              sessionId: "session",
              turnId: "turn",
              attemptId: `try-${++issued}`,
            }),
          }),
        },
      };
      if (mode === "generate") return (await runGenerateText(input)).text;
      let text = "";
      for await (const event of runStreamText(input)) {
        if (event.type === "error") throw event.error;
        if (event.type === "text_delta") text += event.text;
      }
      return text;
    }
    assert.equal(await run("first"), "completed");
    assert.equal(await run("continue"), "completed");
    assert.equal(issued, 3);
    assert.equal(f.posts.length, 3);
    assert.equal(f.posts[0].id, f.posts[1].id);
    assert.notEqual(f.posts[1].id, f.posts[2].id);
  });
}

for (const [channel, modelId, mode, wallJump] of [
  ["workbuddy-ai", "hy4flash-free", "stream", 9_552],
  ["copilot", "fixture-model", "generate", -10_000],
]) {
  for (const shouldExpire of [false, true]) {
    test(`${channel}: Runner ${mode} and real Host ${shouldExpire ? "reissue once" : "survive a clock correction"}`, async (t) => {
      let elapsed = 0;
      t.mock.method(performance, "now", () => elapsed);
      const f = await quotaRoutingFixture(t, protocol, 1, channel, modelId);
      f.setResponse(() => new Response(sse, { headers: { "content-type": "text/event-stream" } }));
      const execution = new AiSdkModelExecution({ env: {} });
      t.after(() => execution.disposeAndWait());
      const cfg = createRegistryProviderConfig(
        parseProviderConfig({
          group: "standard-personal",
          access: { type: "oauth-account", channelId: channel },
          api: { type: protocol, baseUrl: "https://fixture.invalid/v1" },
        }),
      );
      assert.ok(cfg.ok);
      const binding = execution.bindModel({
        providerId: `oauth:${channel}`,
        modelId,
        providerConfig: cfg.config,
        supportsJsonSchemaOutput: false,
        optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
      });
      const resolveModel = (requestAuth) => ({
        ...binding.resolveRequest({
          options: { reasoningLevel: "off", maxOutputTokens: 16 },
          requestAuth,
        }),
        properties: { contextWindow: 4096 },
      });
      let issued = 0;
      const input = {
        env: { LCODE_RUNTIME_ENV: "test" },
        modelIoFullRetentionEnabled: false,
        resolved: resolveModel(),
        resolveModel,
        runtime: defaultRuntime,
        retry: { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
        request: {
          messages: [{ role: "user", content: "fixture" }],
          maxOutputTokens: 16,
          refreshRuntimeHeadersBeforeAttempt: async () => {
            const requestAuth = await f.service.resolveRequestAuth(
              channel,
              modelId,
              protocol,
              "session",
              {
                capability: "single-attempt-routing-v1",
                workspaceKey: "workspace",
                sessionId: "session",
                turnId: "turn",
                attemptId: `fixture-${++issued}`,
                // 有效 Host 票据不应被超前的 CLI 墙钟拒绝。
                createdAt: Date.now() + 9_552,
              },
            );
            if (issued === 1) {
              f.advance(wallJump);
              if (shouldExpire && mode === "generate") {
                // 额度和策略都已开始读取，过期在真正派发前被 Host 发现。
                f.setBeforeRouting(() => {
                  f.setBeforeRouting(undefined);
                  elapsed += 300_000;
                });
              } else {
                elapsed += shouldExpire ? 300_000 : 10_000;
              }
            }
            return { headersApplied: true, requestAuth };
          },
        },
      };
      let text = "";
      if (mode === "generate") text = (await runGenerateText(input)).text;
      else
        for await (const event of runStreamText(input)) {
          if (event.type === "error") throw event.error;
          if (event.type === "text_delta") text += event.text;
        }
      assert.equal(text, "completed");
      assert.equal(issued, shouldExpire ? 2 : 1);
      assert.equal(f.posts.length, 1);
    });
  }
}
