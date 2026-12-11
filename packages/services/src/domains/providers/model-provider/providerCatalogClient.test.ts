import assert from "node:assert/strict";
import test from "node:test";
import { createProviderCatalogClient } from "./providerCatalogClient.js";

const config = {
  group: "standard-personal",
  access: {
    type: "api-key",
    apiKey: "bad",
    apiKeys: [
      { id: "bad", apiKey: "bad", enabled: true },
      { id: "good", apiKey: "good", enabled: true },
    ],
  },
  api: { type: "openai-chat-completions", baseUrl: "https://example.test/v1" },
} as const;

for (const contentType of ["text/html", "application/json", ""])
  test(`malformed catalog ${contentType || "without content type"} reports a safe protocol error`, async () => {
    const client = createProviderCatalogClient(
      async () =>
        new Response("<!doctype html>private-fixture-body", {
          headers: contentType ? { "content-type": contentType } : {},
        }),
    );
    try {
      await assert.rejects(client.listModels(config), (error: Error) => {
        assert.match(error.message, /模型目录响应.*JSON.*HTTP 200/);
        assert.equal(error.message.includes("private-fixture-body"), false);
        return true;
      });
    } finally {
      await client.disposeAndWait?.();
    }
  });

test("model catalog falls through to the next key on authentication failure", async () => {
  const authorizations: string[] = [];
  const client = createProviderCatalogClient(async (_input, init) => {
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    authorizations.push(authorization);
    return authorization.endsWith("bad")
      ? new Response(null, { status: 401 })
      : Response.json({ data: [{ id: "model-b" }, { id: "model-a" }] });
  });
  assert.deepEqual(await client.listModels(config), { models: ["model-b", "model-a"] });
  assert.deepEqual(authorizations, ["Bearer bad", "Bearer good"]);
});

for (const [type, expected] of [
  ["openai-chat-completions", 131072],
  ["openai-responses", 64000],
  ["anthropic-messages", 48000],
] as const) {
  test(`${type} catalog retains output limits for the exact model and active protocol`, async () => {
    const client = createProviderCatalogClient(async () =>
      Response.json({
        data: [
          {
            id: "matched",
            context_length: 1000000,
            max_input_tokens: 800000,
            maximum_output_length: 192000,
            max_output_tokens: 64000,
            max_tokens: 48000,
            top_provider: { max_completion_tokens: 131072 },
          },
          { id: "input-only", context_length: 200000 },
          { id: "invalid", maximum_output_length: -1 },
        ],
      }),
    );
    try {
      assert.deepEqual(await client.listModels({ ...config, api: { ...config.api, type } }), {
        models: ["matched", "input-only", "invalid"],
        outputTokenLimits: { matched: expected },
      });
    } finally {
      await client.disposeAndWait?.();
    }
  });
}

test("api key probe distinguishes invalid credentials from provider errors", async () => {
  const client = createProviderCatalogClient(async (_input, init) => {
    const authorization = new Headers(init?.headers).get("authorization") ?? "";
    return authorization.endsWith("bad")
      ? new Response(null, { status: 403 })
      : new Response(null, { status: 500 });
  });
  assert.deepEqual(await client.probeApiKeys(config), [
    { keyId: "bad", status: "invalid", message: "HTTP 403" },
    { keyId: "good", status: "error", message: "HTTP 500" },
  ]);
});

test("catalog and key probe replace default headers and retain the selected key", async () => {
  const calls: string[][] = [];
  const client = createProviderCatalogClient(async (_input, init) => {
    const headers = new Headers(init?.headers);
    calls.push(
      ["user-agent", "accept", "anthropic-version", "x-api-key"].map((name) => headers.get(name)!),
    );
    return Response.json({ data: [{ id: "fixture-model" }] });
  });
  const custom = {
    ...config,
    api: {
      ...config.api,
      type: "anthropic-messages",
      headers: {
        "User-Agent": "fixture-client/1.0",
        accept: "application/vnd.fixture+json",
        "Anthropic-Version": "2024-01-01",
        "X-API-Key": "unused-fixture-value",
      },
    },
  } as const;
  try {
    await client.listModels(custom);
    await client.probeApiKeys(custom, ["good"]);
    assert.deepEqual(calls, [
      ["fixture-client/1.0", "application/vnd.fixture+json", "2024-01-01", "bad"],
      ["fixture-client/1.0", "application/vnd.fixture+json", "2024-01-01", "good"],
    ]);
  } finally {
    await client.disposeAndWait?.();
  }
});

test("disposed catalog rejects before resolving a new transport", async () => {
  let resolved = 0;
  const client = createProviderCatalogClient(undefined, () => {
    resolved++;
    return fetch;
  });
  client.dispose!();
  await assert.rejects(client.listModels(config), { name: "AbortError" });
  await assert.rejects(client.probeApiKeys(config), { name: "AbortError" });
  assert.equal(resolved, 0);
});

test("catalog close waits late headers, cancels their body and never publishes late models", async () => {
  const entered = Promise.withResolvers<void>(),
    reply = Promise.withResolvers<Response>();
  let cancels = 0,
    closed = false;
  const client = createProviderCatalogClient(async () => {
    entered.resolve();
    return reply.promise;
  });
  const listing = assert.rejects(client.listModels(config), { name: "AbortError" });
  await entered.promise;
  const closing = client.disposeAndWait!().then(() => {
    closed = true;
  });
  try {
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(closed, false);
  } finally {
    reply.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            cancels++;
          },
        }),
      ),
    );
    await Promise.all([listing, closing]);
  }
  assert.equal(cancels, 1);
});

test("catalog exposes physical body cancellation failure and does not consume another key", async () => {
  let calls = 0;
  const client = createProviderCatalogClient(async () => {
    calls++;
    return new Response(
      new ReadableStream({
        cancel() {
          throw new Error("fixture body cleanup");
        },
      }),
      { status: 401 },
    );
  });
  await assert.rejects(client.listModels(config), /fixture body cleanup/);
  await assert.rejects(client.disposeAndWait!(), AggregateError);
  assert.equal(calls, 1);
});

for (const type of ["openai-chat-completions", "openai-responses"] as const) {
  test(`${type} discovers future model service tiers from the catalog`, async (t) => {
    const client = createProviderCatalogClient(async () =>
      Response.json({
        data: [
          {
            id: "example/future-model",
            supported_service_tiers: [
              "fast",
              "ultrafast",
              "priority",
              "flex",
              "default",
              "invalid",
            ],
          },
          { id: "ordinary" },
          { id: "only-default", supported_service_tiers: ["default"] },
          { id: "no-extra-tiers", supported_service_tiers: [] },
        ],
      }),
    );
    t.after(() => client.disposeAndWait?.());
    const catalog = await client.listModels({ ...config, api: { ...config.api, type } });
    assert.deepEqual(catalog.serviceTiers, {
      "example/future-model": ["fast", "ultrafast", "flex"],
      "only-default": [],
      "no-extra-tiers": [],
    });
  });
}

test("chat catalog excludes SystemOne only, including legacy Zen ID-only listings", async (t) => {
  const client = createProviderCatalogClient(async () =>
    Response.json({
      data: [
        "jev-1.13-free",
        "deepseek-v4.1-flash-free",
        { id: "other-judge", supported_endpoints: ["/v1/systemone"] },
        { id: "multi", supported_endpoints: ["/v1/systemone", "/v1/chat/completions"] },
        { id: "judge-model-conversation" },
      ],
    }),
  );
  t.after(() => client.disposeAndWait?.());
  for (const baseUrl of [
    "https://opencode.ai/inference/v1",
    "https://opencode.ai/zen/v1",
    "https://opencode.ai/inference/openai/v1",
  ]) {
    assert.deepEqual(
      (await client.listModels({ ...config, api: { ...config.api, baseUrl } })).models,
      ["deepseek-v4.1-flash-free", "multi", "judge-model-conversation"],
    );
  }
  assert.deepEqual((await client.listModels(config)).models, [
    "jev-1.13-free",
    "deepseek-v4.1-flash-free",
    "multi",
    "judge-model-conversation",
  ]);
});
