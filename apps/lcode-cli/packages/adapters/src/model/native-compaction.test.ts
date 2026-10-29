import assert from "node:assert/strict";
import test from "node:test";
import { generateText } from "ai";
import { parseProviderConfig, type RegistryProviderConfig } from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { normalizeUsage } from "./runner-normalization.js";
import { resolveNativeCompactionCapability } from "./native-compaction-scope.js";
import {
  createNativeCompactionFetch,
  runNativeWire,
  type NativeWireOperation,
} from "./native-compaction-wire.js";

const protocols = ["openai-responses", "anthropic-messages"] as const;
const config = (protocol: (typeof protocols)[number]) =>
  parseProviderConfig({
    group: "standard-personal",
    api: {
      type: protocol,
      baseUrl:
        protocol === "openai-responses"
          ? "https://api.openai.com/v1"
          : "https://api.anthropic.com/v1",
    },
    access: { type: "api-key", apiKey: "fixture-only" },
  }) as RegistryProviderConfig;
const modelId = (protocol: (typeof protocols)[number]) =>
  protocol === "openai-responses" ? "gpt-6-astra" : "claude-opus-5-5";
for (const protocol of protocols)
  test(`${protocol}: one admitted SDK operation preserves the full native window and actual usage`, async () => {
    const providerConfig = config(protocol);
    const capability = resolveNativeCompactionCapability({
      providerId: "fixture",
      modelId: modelId(protocol),
      providerConfig,
    });
    assert.equal(capability.status, "supported");
    const items =
      protocol === "openai-responses"
        ? [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: "retained user" }],
            },
            {
              type: "compaction",
              id: "fixture",
              encrypted_content: "opaque-fixture",
              extra: "preserved",
            },
          ]
        : [
            {
              type: "compaction",
              content: "portable summary",
              signature: "signed-fixture",
              extra: "preserved",
            },
          ];
    let calls = 0;
    const execution = new AiSdkModelExecution(
      {},
      {
        transport: async (input, init) => {
          calls++;
          const request = input instanceof Request ? input : new Request(input, init);
          const body = await request.clone().json();
          if (protocol === "openai-responses") {
            assert.match(request.url, /\/responses\/compact$/);
            assert.equal(body.stream, undefined);
            assert.equal(body.max_output_tokens, undefined);
            return Response.json({
              id: "cmp_fixture",
              created_at: 1,
              output: items,
              usage: {
                input_tokens: 100,
                output_tokens: 10,
                input_tokens_details: { cached_tokens: 20 },
              },
            });
          }
          assert.deepEqual(body.compaction, { type: "summarize" });
          assert.equal(body.stream, false);
          assert.match(request.headers.get("anthropic-beta")!, /compact-2026-09-04/);
          return Response.json({
            id: "cmp_fixture",
            content: items,
            stop_reason: "compaction",
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              iterations: [{ type: "compaction", input_tokens: 100, output_tokens: 10 }],
            },
          });
        },
      },
    );
    const model = execution
      .bindModel({
        providerId: "fixture",
        modelId: modelId(protocol),
        providerConfig,
        supportsJsonSchemaOutput: false,
        optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
      })
      .resolveRequest({ options: { reasoningLevel: "high", maxOutputTokens: 4096 } }).model;
    const operation: NativeWireOperation = { create: capability };
    const result = await runNativeWire(operation, () =>
      generateText({ model, prompt: "history", maxRetries: 0 }),
    );
    assert.equal(calls, 1);
    assert.deepEqual(JSON.parse(operation.result!.window.payload), items);
    const usage = normalizeUsage(result.totalUsage, result.usage.raw);
    assert.equal(usage.inputTokens, 100);
    assert.equal(usage.outputTokens, 10);
    const window = operation.result!.window;
    const marker = "native-marker";
    let continuation: Record<string, any> = {};
    const fetch = createNativeCompactionFetch(async (_input, init) => {
      continuation = JSON.parse(String(init?.body));
      return Response.json({ ok: true });
    });
    const body =
      protocol === "openai-responses"
        ? {
            input: [
              { role: "user", content: marker },
              { role: "user", content: "next" },
            ],
          }
        : {
            messages: [
              { role: "user", content: marker },
              {
                role: "assistant",
                content: [
                  { type: "thinking", thinking: "old", signature: "old-signature" },
                  { type: "text", text: "tail" },
                ],
              },
              { role: "user", content: "next" },
            ],
            tools: [{ name: "changed" }],
          };
    await runNativeWire({ continuation: { window, marker } }, () =>
      fetch(
        `${providerConfig.api.baseUrl}/${protocol === "openai-responses" ? "responses" : "messages"}`,
        { method: "POST", body: JSON.stringify(body) },
      ),
    );
    assert.deepEqual(
      protocol === "openai-responses"
        ? continuation.input.slice(0, -1)
        : continuation.messages[0].content,
      items,
    );
    if (protocol === "anthropic-messages")
      assert.deepEqual(continuation.messages[1].content, [{ type: "text", text: "tail" }]);
    execution.dispose();
  });

test("unverified auth, endpoint, model and rotating keys do not probe; saved scope revisions invalidate windows", () => {
  const providerConfig = config("openai-responses");
  const input = { providerId: "fixture", modelId: "gpt-6-astra", providerConfig };
  assert.equal(
    resolveNativeCompactionCapability({ ...input, dynamicAuth: true }).status,
    "unknown",
  );
  assert.equal(
    resolveNativeCompactionCapability({ ...input, modelId: "unverified" }).status,
    "unknown",
  );
  assert.notEqual(
    resolveNativeCompactionCapability(input).scopeKey,
    resolveNativeCompactionCapability({ ...input, providerSaveGeneration: "new" }).scopeKey,
  );
  assert.equal(
    resolveNativeCompactionCapability({ ...input, modelId: "gpt-6-unverified-variant" }).status,
    "unknown",
  );
  for (const apiKeys of [
    [
      { id: "first", apiKey: "fixture-one" },
      { id: "second", apiKey: "fixture-two" },
    ],
    [{ id: "disabled", apiKey: "fixture-disabled", enabled: false }],
  ]) {
    const multiple = parseProviderConfig({
      group: "standard-personal",
      api: { type: "openai-responses", baseUrl: "https://api.openai.com/v1" },
      access: { type: "api-key", apiKey: "fixture-legacy", apiKeys },
    }) as RegistryProviderConfig;
    assert.equal(
      resolveNativeCompactionCapability({ ...input, providerConfig: multiple }).status,
      "unknown",
    );
  }
  const custom = parseProviderConfig({
    group: "standard-personal",
    api: { type: "openai-responses", baseUrl: "https://fixture.invalid/v1" },
    access: { type: "oauth-account", channelId: "codex" },
  }) as RegistryProviderConfig;
  assert.equal(
    resolveNativeCompactionCapability({ ...input, providerConfig: custom }).status,
    "unknown",
  );
});

test("missing or truncated native blocks cannot produce a candidate or send a continuation", async () => {
  const capability = resolveNativeCompactionCapability({
    providerId: "fixture",
    modelId: "gpt-6-astra",
    providerConfig: config("openai-responses"),
  });
  const op: NativeWireOperation = { create: capability };
  let calls = 0;
  const fetch = createNativeCompactionFetch(async () => {
    calls++;
    return Response.json({ output: [{ type: "compaction" }] });
  });
  await assert.rejects(
    runNativeWire(op, () =>
      fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        body: JSON.stringify({ model: "gpt-6-astra", input: [] }),
      }),
    ),
    /incomplete/,
  );
  assert.equal(calls, 1);
  assert.equal(op.result, undefined);
});

test("an incomplete native window still exposes its billed usage to the original SDK normalizer", async () => {
  const capability = resolveNativeCompactionCapability({
    providerId: "fixture",
    modelId: "gpt-6-astra",
    providerConfig: config("openai-responses"),
  });
  const op: NativeWireOperation = { create: capability };
  let calls = 0;
  const fetch = createNativeCompactionFetch(async () => {
    calls++;
    return Response.json({
      output: [{ type: "compaction" }],
      usage: { input_tokens: 100, output_tokens: 10 },
    });
  });
  const response = await runNativeWire(op, () =>
    fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      body: JSON.stringify({ model: "gpt-6-astra", input: [] }),
    }),
  );
  const projected = await response.json();
  assert.equal(projected.usage.input_tokens, 100);
  assert.equal(op.invalidWindow, true);
  assert.equal(op.result, undefined);
  assert.equal(calls, 1);
});
