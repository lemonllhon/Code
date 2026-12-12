import assert from "node:assert/strict";
import test from "node:test";
import { completeConnectReply, loadPatchedVendor as load } from "./vendor-test-support.ts";

test("Cursor full catalog adds only runnable Anthropic families and strips undefined parameters", async () => {
  const { _internal: m } = await load("cursor/index.mjs");
  const model = {
    name: "claude-fixture",
    vendor: { id: "MODEL_VENDOR_ID_ANTHROPIC" },
    supportsAgent: true,
    parameterDefinitions: [{ id: "thinking" }],
    variants: [
      {
        legacySlug: "claude-fixture",
        parameterValues: [
          { id: "thinking", value: "true" },
          { id: "cyber", value: "false" },
        ],
      },
    ],
  };
  const before = structuredClone(model);
  const catalog = [
    model,
    { ...model, name: "hidden", isHidden: true },
    { ...model, name: "chat-only", isChatOnly: true },
    { ...model, name: "other-vendor", vendor: { id: "other" } },
    {
      ...model,
      name: "unavailable",
      variants: [{ legacySlug: "not-usable", parameterValues: [] }],
    },
  ];
  const found = m.fromCatalog([], catalog, new Set(["claude-fixture"]));
  assert.deepEqual(
    found.map((entry) => entry.name),
    ["claude-fixture"],
  );
  assert.deepEqual(found[0].variants[0].parameterValues, [{ id: "thinking", value: "true" }]);
  assert.deepEqual(m.fromCatalog([model], catalog, new Set(["claude-fixture"])), []);
  assert.deepEqual(model, before);
});

test("Cursor answered old calls permit a new user Run without submitting to an unavailable old owner", async () => {
  const { NativeSessionPool } = await load("cursor/native-session.mjs");
  const pool = new NativeSessionPool();
  const call = {
    id: "call_cursor_abcdef_1_1",
    type: "function",
    function: { name: "inspect", arguments: "{}" },
  };
  const messages = [
    { role: "user", content: "first" },
    { role: "assistant", content: null, tool_calls: [call] },
    { role: "tool", tool_call_id: call.id, content: "done" },
    { role: "assistant", content: "old answer" },
    { role: "user", content: "new task" },
  ];
  const chat = { model: "claude-fixture", messages };
  assert.equal(pool.prepare("fixture-token", chat, "", []).fallback, undefined);
  assert.equal(
    pool.prepare(
      "fixture-token",
      { ...chat, messages: messages.filter((m) => m.role !== "tool") },
      "",
      [],
    ).fallback,
    "historical native calls",
  );
  assert.equal(pool.handles.size, 0);
});

test("ZCode explicit free-first exhaustion in JSON 200 is one quota refusal, without a paid replay", async (t) => {
  const { ZCodeAuthPlugin, _internal: m } = await load("zcode/index.mjs");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let posts = 0;
  globalThis.fetch = async () => {
    posts++;
    return Response.json({ code: 1113, message: "fixture exhausted" });
  };
  m.routes.set("fixture-key\0fixture-jwt", {
    start: false,
    gift: { models: ["GLM-5.3-Flash"] },
    at: Date.now(),
    ttl: 60000,
  });
  const hooks = await ZCodeAuthPlugin({}, { freeFirst: true });
  const loader = await hooks.auth.loader(async () => ({
    type: "oauth",
    access: "fixture-key",
    refresh: JSON.stringify({
      site: "zai",
      key: "fixture-key",
      jwt: "fixture-jwt",
      device: "fixture",
    }),
  }));
  const response = await loader.fetch("https://api.z.ai/api/anthropic/v1/messages", {
    method: "POST",
    routingSingleAttempt: true,
    body: JSON.stringify({
      model: "GLM-5.3-Flash",
      messages: [{ role: "user", content: "fixture" }],
    }),
  });
  assert.equal(response.status, 429);
  assert.equal(JSON.parse(await response.text()).code, 1113);
  assert.equal(posts, 1);
});

test("Qoder sends only client model fields and attributes the selected model", async () => {
  const { _internal: m } = await load("qoder/index.mjs");
  const model = m.modelInfo({
    key: "fixture-model",
    display_name: "Fixture",
    format: "openai",
    source: "system",
    max_input_tokens: 64000,
    enable: true,
    minimal_version: "fixture",
    price_factor: 9,
  });
  const request = m.qoderBody({ messages: [{ role: "user", content: "fixture" }] }, model);
  assert.equal(request.model_config.key, "fixture-model");
  assert.equal(request.business.model_key, "fixture-model");
  assert.equal(request.model_config.max_input_tokens, 64000);
  assert.equal("minimal_version" in request.model_config, false);
  assert.equal("price_factor" in request.model_config, false);
});

test("Qoder preserves explicit effort while small implicit requests keep output for text", async () => {
  const { _internal: m } = await load("qoder/index.mjs");
  const model = m.modelInfo({
    key: "fixture-think",
    is_reasoning: true,
    thinking_config: {
      enabled: { efforts: { low: {}, high: { is_default: true } } },
      disabled: {},
    },
  });
  const body = (extra) =>
    m.qoderBody({ messages: [{ role: "user", content: "Title" }], ...extra }, model).parameters;
  assert.equal(body({ max_tokens: 64 }).enable_thinking, false);
  assert.equal(body({ max_tokens: 64 }).max_tokens, 64);
  assert.equal(body({ max_tokens: 64, reasoning_effort: "high" }).reasoning_effort, "high");
  assert.equal(body({ max_tokens: 32000 }).enable_thinking, true);
});

test("WorkBuddy never inserts default thinking into a short implicit title request", async () => {
  const { _internal: m } = await load("workbuddy/index.mjs");
  const list = [{ id: "fixture", effort: "high" }];
  const small = { model: "fixture", max_tokens: 64 };
  m.withDefaultEffort(small, list);
  assert.equal(small.reasoning_effort, undefined);
  const explicit = { ...small, reasoning_effort: "high" };
  m.withDefaultEffort(explicit, list);
  assert.equal(explicit.reasoning_effort, "high");
});

test("Zed strips unsupported edits from a copy and keeps supported compaction", async () => {
  const { providerRequest } = await load("zed/index.mjs", ["providerRequest"]);
  const compact = { type: "compact_20260112", trigger: { type: "input_tokens", value: 10000 } };
  const request = {
    stream: true,
    messages: [{ role: "user", content: "fixture" }],
    context_management: { edits: [{ type: "clear_thinking_20251015" }, compact] },
  };
  const before = structuredClone(request);
  assert.deepEqual(providerRequest("anthropic", request).req.context_management.edits, [compact]);
  assert.deepEqual(request, before);
  const onlyUnsupported = {
    ...request,
    context_management: { edits: [{ type: "clear_tool_uses_20250919" }] },
  };
  assert.equal("context_management" in providerRequest("anthropic", onlyUnsupported).req, false);
});

test("Devin replays signed thinking in the actual prompt protobuf", async () => {
  const { _internal: m } = await load("devin/index.mjs");
  const request = {
    messages: [
      { role: "user", content: "fixture" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "fixture-thought", signature: "fixture-signature" },
          { type: "tool_use", id: "fixture-call", name: "read", input: {} },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "fixture-call", content: "fixture-result" }],
      },
    ],
  };
  const original = structuredClone(request);
  const bytes = m.buildMessages(request, "claude-opus-5-5", "fixture-key");
  const prompts = m
    .fields(bytes)
    .filter((f) => f.num === 3)
    .flatMap((f) => m.fields(f.data));
  assert.equal(
    Buffer.from(prompts.find((f) => f.num === 11)?.data ?? []).toString(),
    "fixture-thought",
  );
  assert.equal(
    Buffer.from(prompts.find((f) => f.num === 12)?.data ?? []).toString(),
    "fixture-signature",
  );
  assert.deepEqual(request, original);
});

test("Devin Messages emits its signed model's signature after the compatibility patch", async (t) => {
  const { _internal: m } = await load("devin/index.mjs");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let posts = 0;
  globalThis.fetch = async () => {
    posts++;
    return new Response(
      completeConnectReply(
        m.frame(new m.PB().str(9, "fixture-thought").done()),
        m.frame(new m.PB().str(10, "fixture-signature").str(21, "anthropic").done()),
        m.frame(new m.PB().str(3, "fixture-answer").varint(5, 1).done()),
      ),
    );
  };
  const response = await m.completeMessages(
    { key: "fixture", server: "https://fixture.invalid", families: m.familiesOf(m.SNAPSHOT) },
    { model: "claude-opus-5-5", max_tokens: 64, messages: [{ role: "user", content: "fixture" }] },
  );
  const body = await response.json();
  assert.equal(body.content.find((b) => b.type === "thinking")?.signature, "fixture-signature");
  assert.equal(body.content.find((b) => b.type === "text")?.text, "fixture-answer");
  assert.equal(posts, 1);
});

test("CommandCode sends Beam's actual earlier reasoning without rewriting history", async (t) => {
  const { CommandCodePlugin } = await load("commandcode/index.mjs");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ choices: [{ message: { content: "fixture" }, finish_reason: "stop" }] });
  };
  const hooks = await CommandCodePlugin();
  const loader = await hooks.auth.loader(async () => ({
    type: "api",
    key: "fixture",
    metadata: { plan: "GOAT" },
  }));
  const body = {
    model: "reflection/beam:free",
    messages: [
      { role: "user", content: "fixture" },
      { role: "assistant", content: "prior", reasoning: "prior-reasoning" },
      { role: "user", content: "continue" },
    ],
  };
  const before = structuredClone(body);
  const response = await loader.fetch("https://api.commandcode.ai/provider/v1/chat/completions", {
    method: "POST",
    routingSingleAttempt: true,
    body: JSON.stringify(body),
  });
  await response.text();
  assert.equal(sent.messages[1].reasoning_content, "prior-reasoning");
  assert.deepEqual(body, before);
});

test("CommandCode leaves a newly learned reasoning refusal to the Runner after one POST", async (t) => {
  const { CommandCodePlugin } = await load("commandcode/index.mjs");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  let posts = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/chat/completions")) posts++;
    return Response.json(
      { error: { message: "Missing required parameter: reasoning_content" } },
      { status: 400 },
    );
  };
  const hooks = await CommandCodePlugin();
  const loader = await hooks.auth.loader(async () => ({
    type: "api",
    key: "fixture",
    metadata: { plan: "GOAT" },
  }));
  const response = await loader.fetch("https://api.commandcode.ai/provider/v1/chat/completions", {
    method: "POST",
    routingSingleAttempt: true,
    body: JSON.stringify({
      model: "fixture-unknown",
      messages: [
        { role: "user", content: "fixture" },
        { role: "assistant", content: "prior" },
        { role: "user", content: "continue" },
      ],
    }),
  });
  assert.equal(response.status, 400);
  await response.text();
  assert.equal(posts, 1);
});
