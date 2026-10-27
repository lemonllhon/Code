import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { createOpenAI } from "@ai-sdk/openai";
import {
  createRootTraceContext,
  observeLocalTurnPreparation,
  type LocalTurnPreparationFact,
  type TraceContext,
} from "@lcode/contracts";
import { createProviderNetworkTransport } from "@lcode/provider-node/network";
import { localTtftPreparationName } from "@lcode/shared";
import { measureModelPreparation } from "./local-model-preparation.js";
import { resolveModelForAttempt } from "./runner-runtime-headers.js";
import { admitAttempt } from "./request-admission.js";
import { runStreamText } from "./runner-stream.js";
import { runGenerateText } from "./runner-generate.js";
import { defaultRuntime, type ResolvedAiSdkModel } from "./runner-runtime.js";

function trace(id: string): TraceContext {
  return {
    ...createRootTraceContext(),
    queryId: id as TraceContext["queryId"],
    sessionId: "sess_timing_fixture" as TraceContext["sessionId"],
    turnId: "turn_timing_fixture" as TraceContext["turnId"],
  };
}
function names(facts: LocalTurnPreparationFact[]) {
  return facts
    .filter((fact) => fact.end !== undefined)
    .map((fact) => localTtftPreparationName({ id: fact.id, stage: "request_assembly" }));
}

test("disabled observation returns the original promise without another async boundary", async () => {
  const pending = Promise.resolve(42);
  assert.equal(
    measureModelPreparation({}, "request_auth", () => pending),
    pending,
  );
  assert.equal(await pending, 42);
});

test("auth then key acquisition preserve order, values and request correlation", async () => {
  const id = "timing-auth-fixture";
  const facts: LocalTurnPreparationFact[] = [],
    order: string[] = [];
  const off = observeLocalTurnPreparation(id, (fact) => facts.push(fact));
  const model = {
    providerId: "fixture",
    modelId: "fixture",
    providerKind: "openai",
    properties: { contextWindow: 1000 },
    acquireApiKeyAttempt: async () => {
      order.push("key");
      return undefined;
    },
  } as unknown as ResolvedAiSdkModel;
  try {
    const result = await resolveModelForAttempt({
      attempt: 1,
      requestId: "request-fixture",
      resolveModel: () => model,
      request: {
        messages: [],
        traceContext: trace(id),
        refreshRuntimeHeadersBeforeAttempt: async () => {
          order.push("auth");
          return { headersApplied: true, requestAuth: { apiKey: "synthetic-secret" } };
        },
      },
    });
    assert.equal(result, model);
    assert.deepEqual(order, ["auth", "key"]);
    assert.deepEqual(names(facts), ["request_auth", "api_key"]);
    assert.ok(facts.every((fact) => fact.requestId === "request-fixture"));
    assert.ok(!JSON.stringify(facts).includes("synthetic-secret"));
  } finally {
    off();
  }
});

test("queued admission cancellation closes timing and preserves the original rejection", async () => {
  const id = "timing-admission-fixture";
  const controller = new AbortController(),
    reason = new Error("fixture cancel");
  const facts: LocalTurnPreparationFact[] = [];
  const off = observeLocalTurnPreparation(id, (fact) => facts.push(fact));
  try {
    await assert.rejects(
      admitAttempt({
        traceContext: trace(id),
        requestId: "queued-fixture",
        signal: controller.signal,
        model: { providerId: "fixture", modelId: "fixture" },
        admission: {
          tryAcquire: () => undefined,
          acquire: async () => {
            controller.abort(reason);
            throw reason;
          },
        },
      }),
      (error) => error === reason,
    );
    assert.deepEqual(names(facts), ["model_admission"]);
    assert.equal(facts.at(-1)?.outcome, "cancelled");
  } finally {
    off();
  }
});

test("invalid auth closes a failed span and does not acquire a key", async () => {
  const id = "timing-invalid-auth";
  const facts: LocalTurnPreparationFact[] = [];
  const off = observeLocalTurnPreparation(id, (fact) => facts.push(fact));
  const model = {
    providerId: "fixture",
    modelId: "fixture",
    providerKind: "openai",
    properties: {},
    acquireApiKeyAttempt: async () => assert.fail("must not acquire after invalid auth"),
  } as unknown as ResolvedAiSdkModel;
  try {
    await assert.rejects(
      resolveModelForAttempt({
        attempt: 1,
        resolveModel: () => model,
        request: {
          messages: [],
          traceContext: trace(id),
          refreshRuntimeHeadersBeforeAttempt: async () => ({ headersApplied: false }),
        },
      }),
    );
    assert.deepEqual(names(facts), ["request_auth"]);
    assert.equal(facts.at(-1)?.outcome, "failed");
  } finally {
    off();
  }
});

function payload(responses: boolean) {
  return responses
    ? {
        id: "resp_fixture",
        created_at: 1,
        model: "fixture",
        status: "completed",
        output: [
          {
            type: "message",
            id: "msg_fixture",
            role: "assistant",
            content: [{ type: "output_text", text: "pong", annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
      }
    : {
        id: "chat_fixture",
        model: "fixture",
        created: 1,
        choices: [
          { index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      };
}
function frames(responses: boolean) {
  return responses
    ? [
        {
          type: "response.created",
          response: { ...payload(true), output: [], status: "in_progress" },
        },
        {
          type: "response.output_item.added",
          output_index: 0,
          item: { type: "message", id: "msg_fixture", role: "assistant", content: [] },
        },
        {
          type: "response.output_text.delta",
          item_id: "msg_fixture",
          output_index: 0,
          content_index: 0,
          delta: "pong",
        },
        { type: "response.completed", response: payload(true) },
      ]
    : [
        { id: "chat", choices: [{ index: 0, delta: { content: "pong" }, finish_reason: null }] },
        { id: "chat", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ];
}
for (const { responses, streaming, retryOnce } of [
  { responses: false, streaming: false, retryOnce: false },
  { responses: false, streaming: true, retryOnce: false },
  { responses: true, streaming: false, retryOnce: false },
  { responses: true, streaming: true, retryOnce: false },
  { responses: false, streaming: false, retryOnce: true },
]) {
  test(`${responses ? "Responses" : "Chat"} ${streaming ? "stream" : "generate"}${retryOnce ? " retry" : ""} SDK retains real network observation`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      bodies.push(body);
      if (retryOnce && bodies.length === 1) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "fixture transient failure" } }));
        return;
      }
      res.writeHead(200, {
        "content-type": streaming ? "text/event-stream" : "application/json",
      });
      res.end(
        streaming
          ? frames(responses)
              .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
              .join("") + "data: [DONE]\n\n"
          : JSON.stringify(payload(responses)),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const transport = createProviderNetworkTransport(async () => ({}));
    const sdk = createOpenAI({
      apiKey: "synthetic",
      baseURL: `http://127.0.0.1:${address.port}/v1`,
      fetch: transport.fetch,
    });
    const model = {
      providerId: "fixture",
      modelId: "fixture",
      providerKind: "openai",
      model: responses ? sdk.responses("fixture") : sdk.chat("fixture"),
      properties: {
        contextWindow: 1000,
        inputFormat: { text: true, image: false },
        requiresMfjsToolSchema: false,
      },
    } as unknown as ResolvedAiSdkModel;
    const id = `sdk-${responses}-${streaming}`;
    const facts: LocalTurnPreparationFact[] = [];
    const off = observeLocalTurnPreparation(id, (fact) => facts.push(fact));
    const input = {
      env: { LCODE_RUNTIME_ENV: "test" },
      modelIoFullRetentionEnabled: false,
      request: {
        messages: [{ role: "user" as const, content: "fixture" }],
        traceContext: trace(id),
      },
      resolved: model,
      resolveModel: () => model,
      runtime: defaultRuntime,
      retry: {
        maxAttempts: retryOnce ? 2 : 1,
        baseDelayMs: 0,
        maxDelayMs: 0,
        backoffFactor: 1,
        jitter: false,
      },
      streamIdleTimeoutMs: 5000,
    };
    try {
      if (streaming) {
        for await (const _event of runStreamText(input)) {
          /* drain */
        }
      } else assert.equal((await runGenerateText(input)).text, "pong");
      const completed = names(facts);
      for (const stage of [
        "model_admission",
        "api_key",
        "adapter_prepare",
        "sdk_prepare",
        "network_prepare",
        "transport_dispatch",
        "http_send_wait",
        "http_send",
      ])
        assert.ok(completed.includes(stage), `missing ${stage}: ${completed.join(",")}`);
      assert.equal(bodies.length, retryOnce ? 2 : 1);
      const wire = facts.find((fact) => fact.id.endsWith(":http_send"));
      assert.ok(wire?.requestId);
      assert.equal(
        facts.filter((fact) => fact.id.endsWith(":http_send")).length,
        retryOnce ? 4 : 2,
      );
      if (retryOnce)
        assert.equal(
          new Set(
            facts.filter((fact) => fact.id.endsWith(":http_send")).map((fact) => fact.requestId),
          ).size,
          2,
        );
      const recordedFacts = facts.length;
      off();
      if (streaming) {
        for await (const _event of runStreamText(input)) {
          /* unobserved control */
        }
      } else await runGenerateText(input);
      assert.equal(facts.length, recordedFacts);
      assert.deepEqual(bodies.at(-1), bodies[0]);
    } finally {
      off();
      await transport.disposeAndWait();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
