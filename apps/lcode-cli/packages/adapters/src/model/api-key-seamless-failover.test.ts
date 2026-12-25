import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createPhysicalRequestAccounting,
  createRootTraceContext,
  createSessionId,
  createTurnId,
  type ModelInputMessage,
} from "@lcode/contracts";
import { createRegistryProviderConfig, parseProviderConfig } from "@lcode/provider";
import { AiSdkModelExecution } from "./model-execution.js";
import { runGenerateText } from "./runner-generate.js";
import { runStreamText } from "./runner-stream.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";

function completion(headers?: HeadersInit) {
  return Response.json(
    {
      id: "fixture",
      choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    },
    { headers },
  );
}

function refusal(status: number, scope?: string, code = "denied") {
  return Response.json(
    { error: { code, message: "fixture denied" } },
    { status, headers: scope ? { "x-lcode-rate-limit-scope": scope, "retry-after": "60" } : {} },
  );
}

// 复用真实 Runner 与同一轮的作用域。只有供应商传输使用合成响应，记录每次物理派发。
async function fixture(
  t: TestContext,
  shared: boolean,
  response: (post: number) => Response,
  pools?: string[],
) {
  const directory = shared ? await mkdtemp(join(tmpdir(), "lcode-key-switch-")) : undefined;
  const sent: string[] = [];
  const emitted: string[] = [];
  const bodies: { messages: { role: string; tool_call_id?: string; content?: string }[] }[] = [];
  const execution = new AiSdkModelExecution(
    { routingQuotaDirectory: directory },
    {
      transport: async (input) => {
        const request = new Request(input);
        sent.push(request.headers.get("authorization")!.slice("Bearer ".length));
        bodies.push(await request.json());
        return response(sent.length);
      },
    },
  );
  t.after(async () => {
    await execution.disposeAndWait();
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  const provider = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      routing: { version: 1, strategy: "primary-backup" },
      api: { type: "openai-chat-completions", baseUrl: "https://fixture.invalid/v1" },
      access: {
        type: "api-key",
        apiKeys: ["first", "second", "third"].slice(0, pools?.length ?? 2).map((id, i) => ({
          id,
          apiKey: id,
          enabled: true,
          ...(pools ? { routing: { quotaPoolId: pools[i] } } : {}),
        })),
      },
    }),
  );
  assert.ok(provider.ok);
  const traceContext = createRootTraceContext({
    sessionId: createSessionId(),
    turnId: createTurnId(),
  });
  const accounting = createPhysicalRequestAccounting({ maxRequests: 8, maxReservedTokens: 960 });
  const messages: ModelInputMessage[] = [{ role: "user", content: "fixture" }];
  const run = async (modelId = "fixture", maxAttempts = 2, stream = false) => {
    const bound = execution.bindModel({
      providerId: "fixture",
      modelId,
      providerSaveGeneration: "save-1",
      providerConfig: provider.config,
      supportsJsonSchemaOutput: false,
      optionSpecs: { reasoningLevel: { map: "{}" }, maxOutputTokens: { map: "{}" } },
    });
    const resolveModel = () =>
      ({
        ...bound.resolveRequest({ options: { maxOutputTokens: 20, reasoningLevel: "medium" } }),
        properties: { contextWindow: 100, supportsToolCall: true },
      }) as unknown as ResolvedAiSdkModel;
    const input = {
      env: { LCODE_RUNTIME_ENV: "test" },
      modelIoFullRetentionEnabled: false,
      request: { messages, traceContext, maxOutputTokens: 20 },
      resolveModel,
      resolved: resolveModel(),
      runtime: defaultRuntime,
      retry: { maxAttempts, baseDelayMs: 0, maxDelayMs: 0, backoffFactor: 1, jitter: false },
      statusSink: accounting,
      physicalRequestAccounting: accounting,
      streamIdleTimeoutMs: 10_000,
    };
    if (!stream) return (await runGenerateText(input)).text;
    for await (const event of runStreamText(input))
      if (event.type === "text_delta") emitted.push(event.text);
    return emitted.join("");
  };
  return { run, messages, sent, bodies, accounting, emitted };
}

for (const shared of [false, true]) {
  const owner = shared ? "file" : "local";
  for (const [status, scope, code] of [
    [401, undefined],
    [403, undefined],
    [402, undefined],
    [429, "key"],
    [429, undefined, "insufficient_quota"],
    [400, "model", "insufficient_quota"],
    [402, "model"],
    [403, "model"],
    [429, "model"],
  ] as const)
    test(`${owner}: same-turn tool continuation switches once for ${status} ${scope ?? code ?? "key"}`, async (t) => {
      const f = await fixture(t, shared, (n) =>
        n === 2 ? refusal(status, scope, code) : completion(),
      );
      assert.equal(await f.run(), "ok");
      f.messages.push(
        { role: "assistant", content: "", toolCalls: [{ id: "call", name: "Read", input: {} }] },
        { role: "tool", toolCallId: "call", toolName: "Read", content: "fixture-result" },
      );
      assert.equal(await f.run(), "ok");
      assert.deepEqual(f.sent, ["first", "first", "second"]);
      assert.equal(f.accounting.snapshot().requests.length, 3);
      assert.deepEqual(f.bodies[1]!.messages, f.bodies[2]!.messages);
      assert.deepEqual(
        f.bodies[2]!.messages.filter((m) => m.role === "tool"),
        [{ role: "tool", tool_call_id: "call", content: "fixture-result" }],
      );
      if (scope === "model") {
        assert.equal(await f.run("other"), "ok");
        assert.equal(f.sent.at(-1), "first");
      }
    });

  for (const [status, scope] of [
    [400, "model"],
    [401, "request"],
    [401, "provider"],
    [403, "request"],
    [403, "provider"],
    [402, "request"],
    [402, "provider"],
  ] as const)
    test(`${owner}: ${status} ${scope} does not replay or discard the Key`, async (t) => {
      const f = await fixture(t, shared, (n) => (n === 2 ? refusal(status, scope) : completion()));
      await f.run();
      await assert.rejects(f.run(), /fixture denied/);
      assert.deepEqual(f.sent, ["first", "first"]);
      if (scope === "provider") {
        // 供应商层的拒绝必须保护全部 Key，后续准入不能向任一候选派发。
        await assert.rejects(f.run("fixture", 1), /route-cooling/);
        assert.deepEqual(f.sent, ["first", "first"]);
        return;
      }
      assert.equal(await f.run(), "ok");
      assert.deepEqual(f.sent, ["first", "first", "first"]);
    });

  for (const status of [402, 403, 429])
    test(`${owner}: ${status} pool bypasses all siblings and uses an independent pool`, async (t) => {
      const f = await fixture(
        t,
        shared,
        (n) => (n === 2 ? refusal(status, "pool") : completion()),
        ["team", "team", "other"],
      );
      await f.run();
      assert.equal(await f.run(), "ok");
      assert.deepEqual(f.sent, ["first", "first", "third"]);
    });

  for (const [status, scope, code] of [
    [402, "key"],
    [429, "key"],
    [400, "model", "insufficient_quota"],
    [402, "model"],
    [403, "model"],
    [429, "model"],
  ] as const)
    test(`${owner}: ${status} ${scope} allows a healthy sibling in the same pool`, async (t) => {
      // 共享账本拒绝第一把后，第二把必须能独立准入，不能和已撤销的票据冲突。
      const f = await fixture(
        t,
        shared,
        (n) => (n === 2 ? refusal(status, scope, code) : completion()),
        ["team", "team", "other"],
      );
      await f.run();
      assert.equal(await f.run(), "ok");
      assert.deepEqual(f.sent, ["first", "first", "second"]);
      assert.equal(f.accounting.snapshot().requests.length, 3);
    });

  test(`${owner}: explicit pool names beginning with key: still share their balance`, async (t) => {
    const f = await fixture(t, shared, (n) => (n === 2 ? refusal(402) : completion()), [
      "key:team",
      "key:team",
      "other",
    ]);
    await f.run();
    assert.equal(await f.run(), "ok");
    assert.deepEqual(f.sent, ["first", "first", "third"]);
  });

  for (const scope of ["key", "model"])
    for (const status of [402, 429])
      test(`${owner}: ${status} zero remaining for one ${scope} does not empty the entire pool`, async (t) => {
        const f = await fixture(
          t,
          shared,
          (n) => {
            if (n !== 2) return completion();
            const result = refusal(status, scope);
            result.headers.set("x-ratelimit-limit-requests", "100");
            result.headers.set("x-ratelimit-remaining-requests", "0");
            result.headers.set("x-ratelimit-reset-requests", "60s");
            return result;
          },
          ["team", "team", "other"],
        );
        await f.run();
        assert.equal(await f.run(), "ok");
        assert.deepEqual(f.sent, ["first", "first", "second"]);
        if (scope === "model") {
          assert.equal(await f.run("other"), "ok");
          assert.equal(f.sent.at(-1), "first");
        }
      });

  for (const portability of ["account-bound", "provider-session-bound"])
    for (const status of [401, 402])
      test(`${owner}: ${portability} preserves the original ${status} without a rotation attempt`, async (t) => {
        const f = await fixture(t, shared, (n) => {
          if (n === 1)
            return completion({
              "x-lcode-cache-portability": portability,
              "x-lcode-cache-ttl-ms": "90000",
            });
          if (n !== 2) return completion();
          const result = refusal(status, "key");
          result.headers.delete("retry-after");
          result.headers.set("retry-after-ms", "100");
          return result;
        });
        await f.run();
        await assert.rejects(f.run(), /fixture denied/);
        assert.deepEqual(f.sent, ["first", "first"]);
        assert.equal(f.accounting.snapshot().requests.length, 2);
      });

  test(`${owner}: no extra Key attempt when the request budget is spent`, async (t) => {
    const f = await fixture(t, shared, (n) => (n === 2 ? refusal(402) : completion()));
    await f.run();
    await assert.rejects(f.run("fixture", 1), /fixture denied/);
    assert.deepEqual(f.sent, ["first", "first"]);
    assert.equal(f.accounting.snapshot().requests.length, 2);
  });

  test(`${owner}: a refusal after committed SSE output never replays the request`, async (t) => {
    const frame = {
      id: "fixture",
      choices: [
        { index: 0, delta: { role: "assistant", content: "partial" }, finish_reason: null },
      ],
    };
    const error = { error: { code: 429, message: "key rate limited" } };
    const f = await fixture(t, shared, (n) =>
      n === 2
        ? new Response(`data: ${JSON.stringify(frame)}\n\ndata: ${JSON.stringify(error)}\n\n`, {
            headers: { "content-type": "text/event-stream", "x-lcode-rate-limit-scope": "key" },
          })
        : completion(),
    );
    await f.run();
    await assert.rejects(f.run("fixture", 2, true));
    assert.equal(f.emitted.join(""), "partial");
    assert.deepEqual(f.sent, ["first", "first"]);
    assert.equal(f.accounting.snapshot().requests.length, 2);
  });

  for (const portability of ["portable", "account-bound", "provider-session-bound"])
    test(`${owner}: admission after first response honours ${portability} with zero remaining`, async (t) => {
      const f = await fixture(t, shared, (n) =>
        n === 1
          ? completion({
              "x-lcode-cache-portability": portability,
              "x-lcode-cache-ttl-ms": "90000",
              "x-ratelimit-limit-requests": "100",
              "x-ratelimit-remaining-requests": "0",
              "x-ratelimit-reset-requests": "60s",
            })
          : completion(),
      );
      assert.equal(await f.run(), "ok");
      if (portability === "portable") {
        assert.equal(await f.run("fixture", 1), "ok");
        assert.deepEqual(f.sent, ["first", "second"]);
      } else {
        await assert.rejects(f.run("fixture", 1));
        assert.deepEqual(f.sent, ["first"]);
      }
    });
}
