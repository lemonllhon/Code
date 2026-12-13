import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPhysicalRequestAccounting } from "@lcode/contracts";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  RoutingError,
  type ProviderApiKey,
  type RegistryProviderConfig,
  type RoutingStrategy,
} from "@lcode/provider";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";
import { AiSdkModelExecution } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";

const textFrame =
  'data: {"id":"fixture","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":null}]}\n\n' +
  'data: {"id":"fixture","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

function createRunnerFixture(options: {
  mode: "generate" | "stream";
  strategy: RoutingStrategy;
  apiKeys: readonly ProviderApiKey[];
  routingQuotaDirectory?: string;
  maxAttempts?: number;
  transport: (auth: string, count: number) => Promise<Response> | Response;
}) {
  const sent: string[] = [];
  const execution = new AiSdkModelExecution(
    options.routingQuotaDirectory ? { routingQuotaDirectory: options.routingQuotaDirectory } : {},
    {
      transport: async (input) => {
        const auth = new Request(input).headers.get("authorization")!;
        sent.push(auth);
        return options.transport(auth, sent.length);
      },
    },
  );
  const bound = execution.bindModel({
    providerId: "fixture",
    modelId: "fixture",
    providerSaveGeneration: "save-1",
    providerConfig: new ProviderConfig({
      routing: { version: 1, strategy: options.strategy },
      group: "standard-personal",
      api: new ProviderApiConfig({
        type: "openai-chat-completions",
        baseUrl: "https://example.test/v1",
      }),
      access: new ApiKeyAccessConfig({ apiKeys: [...options.apiKeys] }),
    }) as RegistryProviderConfig,
    supportsJsonSchemaOutput: false,
    optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
  });
  const resolveModel = () =>
    ({
      ...bound.resolveRequest({ options: { maxOutputTokens: 20, reasoningLevel: "medium" } }),
      properties: {
        contextWindow: 100,
        inputFormat: { text: true },
        outputFormat: { text: true },
        supportsToolCall: true,
      },
    }) as unknown as ResolvedAiSdkModel;
  const accounting = createPhysicalRequestAccounting({ maxRequests: 8, maxReservedTokens: 960 });
  const input = {
    env: { LCODE_RUNTIME_ENV: "test" },
    modelIoFullRetentionEnabled: false,
    request: {
      messages: [{ role: "user" as const, content: "fixture" }],
      maxOutputTokens: 20,
    },
    resolveModel,
    resolved: resolveModel(),
    runtime: defaultRuntime,
    retry: {
      maxAttempts: options.maxAttempts ?? 3,
      baseDelayMs: 0,
      maxDelayMs: 0,
      backoffFactor: 1,
      jitter: false,
    },
    statusSink: accounting,
    physicalRequestAccounting: accounting,
    streamIdleTimeoutMs: 1000,
  };
  const run = async () => {
    if (options.mode === "generate") return (await runGenerateText(input)).text;
    let text = "";
    for await (const event of runStreamText(input))
      if (event.type === "text_delta") text += event.text;
    return text;
  };
  return { execution, run, sent, accounting };
}

const okResponse = (mode: "generate" | "stream") =>
  mode === "generate"
    ? Response.json({
        id: "fixture",
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    : new Response(textFrame, { headers: { "content-type": "text/event-stream" } });

for (const strategy of ["primary-backup", "reliable-first"] as const)
  for (const mode of ["generate", "stream"] as const)
    test(`shared-owner ${strategy} (${mode}): HTTP 402 on primary Key fails over to backup Key without deadlocking`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "lcode-key-402-"));
      const f = createRunnerFixture({
        mode,
        strategy,
        routingQuotaDirectory: directory,
        apiKeys: [
          { id: "primary", apiKey: "primary", enabled: true },
          { id: "backup", apiKey: "backup", enabled: true },
        ],
        transport: (auth) => {
          if (auth === "Bearer primary") {
            return Response.json(
              { error: { code: "insufficient_quota", message: "Credit balance exhausted" } },
              { status: 402 },
            );
          }
          return okResponse(mode);
        },
      });
      try {
        assert.equal(await f.run(), "ok");
        assert.deepEqual(f.sent, ["Bearer primary", "Bearer backup"]);
        // 后续新请求在冷却期内也直接命中 backup，不再重复打向已耗尽的 primary。
        assert.equal(await f.run(), "ok");
        assert.deepEqual(f.sent, ["Bearer primary", "Bearer backup", "Bearer backup"]);
      } finally {
        await f.execution.disposeAndWait();
        await rm(directory, { recursive: true, force: true });
      }
    });

for (const [label, status, body] of [
  [
    "429 insufficient_quota",
    429,
    { error: { code: "insufficient_quota", message: "You exceeded your current quota" } },
  ],
  ["429 zhipu 1113", 429, { error: { code: "1113", message: "余额不足" } }],
  ["200 json zhipu 1113", 200, { error: { code: "1113", message: "余额不足" } }],
] as const) {
  test(`shared-owner primary-backup: ${label} rotates from exhausted Key to healthy backup Key`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-key-quota-code-"));
    const f = createRunnerFixture({
      mode: "generate",
      strategy: "primary-backup",
      routingQuotaDirectory: directory,
      apiKeys: [
        { id: "primary", apiKey: "primary", enabled: true },
        { id: "backup", apiKey: "backup", enabled: true },
      ],
      transport: (auth) =>
        auth === "Bearer primary" ? Response.json(body, { status }) : okResponse("generate"),
    });
    try {
      assert.equal(await f.run(), "ok");
      assert.deepEqual(f.sent, ["Bearer primary", "Bearer backup"]);
    } finally {
      await f.execution.disposeAndWait();
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test("single-key 402 terminates immediately without extra retries, even if external server spoofs failover header", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-single-key-402-"));
  const f = createRunnerFixture({
    mode: "generate",
    strategy: "reliable-first",
    routingQuotaDirectory: directory,
    apiKeys: [{ id: "only", apiKey: "only", enabled: true }],
    transport: () =>
      Response.json(
        { error: { code: "insufficient_quota", message: "Exhausted" } },
        {
          status: 402,
          headers: {
            [PROVIDER_ROUTING_FAILOVER_HEADER]: "account",
            "x-lcode-credit-exhausted": "codex",
          },
        },
      ),
  });
  try {
    await assert.rejects(f.run);
    assert.deepEqual(f.sent, ["Bearer only"]);
  } finally {
    await f.execution.disposeAndWait();
    await rm(directory, { recursive: true, force: true });
  }
});

test("two Keys in the same quotaPoolId do not rotate within the same exhausted pool on 402", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-same-pool-402-"));
  const f = createRunnerFixture({
    mode: "generate",
    strategy: "primary-backup",
    routingQuotaDirectory: directory,
    apiKeys: [
      { id: "k1", apiKey: "k1", enabled: true, routing: { quotaPoolId: "shared-org" } },
      { id: "k2", apiKey: "k2", enabled: true, routing: { quotaPoolId: "shared-org" } },
    ],
    transport: () =>
      Response.json(
        { error: { code: "credit_balance_exhausted", message: "Org balance empty" } },
        { status: 402 },
      ),
  });
  try {
    await assert.rejects(f.run);
    assert.deepEqual(f.sent, ["Bearer k1"]);
  } finally {
    await f.execution.disposeAndWait();
    await rm(directory, { recursive: true, force: true });
  }
});

test("shared-owner provider-scoped 429 continues blocking all Keys without bypassing provider cooldown", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-provider-429-"));
  const f = createRunnerFixture({
    mode: "generate",
    strategy: "primary-backup",
    routingQuotaDirectory: directory,
    maxAttempts: 1,
    apiKeys: [
      { id: "k1", apiKey: "k1", enabled: true },
      { id: "k2", apiKey: "k2", enabled: true },
    ],
    transport: () =>
      Response.json(
        { error: { code: 429, message: "Too many requests" } },
        { status: 429, headers: { "retry-after": "60" } },
      ),
  });
  try {
    await assert.rejects(f.run);
    assert.deepEqual(f.sent, ["Bearer k1"]);
    // 下一请求在共享 owner 上仍被 provider 级冷却拒绝，不能绕过打向 k2。
    await assert.rejects(f.run, (error: unknown) => {
      assert.ok(
        error instanceof RoutingError
          ? error.code === "route-cooling"
          : String(error).includes("route-cooling"),
      );
      return true;
    });
    assert.deepEqual(f.sent, ["Bearer k1"]);
  } finally {
    await f.execution.disposeAndWait();
    await rm(directory, { recursive: true, force: true });
  }
});
