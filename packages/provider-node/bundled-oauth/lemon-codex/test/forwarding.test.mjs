import assert from "node:assert/strict";
import test from "node:test";
import { createDriver } from "../index.mjs";

const model = "gpt-6.2-astra";
const context = {
  connectionId: "test",
  requestWorkspaceKey: "workspace",
  requestSessionKey: "chat",
};
const messages = [{ role: "user", content: "hi" }];
const tools = [
  { type: "function", name: "weather", parameters: { type: "object", properties: {} } },
];
const result = { type: "function_call_output", call_id: "a", output: "sunny" };
const tool = {
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: "request-a" },
        params: { turnId: "turn", callId: "a", tool: "weather", arguments: "{}" },
      },
    },
  },
};
const notice = (type, params) => ({ result: { notification: { [type]: { params } } } });
const reroute = notice("modelRerouted", {
  turnId: "turn",
  fromModel: model,
  toModel: "other-model",
});
const finished = [
  notice("itemAgentMessageDelta", { turnId: "turn", delta: "hello" }),
  notice("turnCompleted", { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } }),
];

function fixture(t, { first = finished, catalog = [] } = {}) {
  const calls = [];
  let attached = false;
  const driver = createDriver({
    oauth: { codex: { fresh: async () => ({ access: "fixture", accountId: "test" }) } },
    async fetch(_url, init) {
      const { method, request } = JSON.parse(init.body);
      const op = method.split("/").at(-1);
      calls.push({ op, request });
      if (op === "ListModels") return Response.json({ data: { values: catalog } });
      if (op === "Prewarm") return Response.json({ thread: { id: `thread-${calls.length}` } });
      if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
      if (op !== "Attach") return Response.json({});
      const events = attached ? finished : first;
      attached = true;
      return new Response(events.map((event) => JSON.stringify(event) + "\n").join(""), {
        headers: { "content-type": "application/x-ndjson" },
      });
    },
  });
  t.after(() => driver.dispose());
  return {
    driver,
    calls,
    requests: (op) => calls.filter((call) => call.op === op).map((call) => call.request),
    send: (body, { path = "responses", headers, scope = context } = {}) =>
      driver.fetch(
        new Request(`https://codex-cloud-backend.chatgpt.com/v1/${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ model, ...body }),
        }),
        scope,
      ),
  };
}

for (const [path, body] of [
  ["responses", { input: "hi" }],
  ["chat/completions", { messages }],
  ["messages", { messages }],
]) {
  test(`${path} uses the service route and max defaults without a spare thread`, async (t) => {
    const { calls, requests, send } = fixture(t);
    const response = await send({ ...body, stream: true }, { path });
    assert.match(await response.text(), /hello/);
    assert.deepEqual(
      calls.map((c) => c.op),
      ["Prewarm", "Attach", "AddUserMessage"],
    );
    const [prewarm] = requests("Prewarm");
    assert.equal(prewarm.threadSource, "aeon");
    assert.equal(prewarm.serviceName, "orbit_cca");
    assert.equal(prewarm.config.model_context_window, 872000);
    assert.equal(requests("AddUserMessage")[0].effort, "max");
  });
}

for (const [service, window, expected] of [
  ["orbit_cca_web", "off", undefined],
  ["orbit_cca_desktop", "128000", 128000],
  ["codex_work_desktop", "max", 872000],
]) {
  test(`explicit service ${service}, window ${window} and request options reach the wire`, async (t) => {
    const { requests, send } = fixture(t);
    const response = await send(
      { input: "hi", reasoning: { effort: "high", summary: "none" }, service_tier: "priority" },
      { headers: { "x-codex-aeon-service": service, "x-codex-context-window": window } },
    );
    assert.equal(response.status, 200);
    const [prewarm] = requests("Prewarm");
    assert.equal(prewarm.serviceName, service);
    assert.equal(prewarm.config?.model_context_window, expected);
    const [add] = requests("AddUserMessage");
    assert.equal(add.effort, "high");
    assert.equal(add.summary, undefined);
    assert.equal(add.serviceTier.string, "fast");
  });
}

test("live model maximum bounds the advertised and requested window", async (t) => {
  const { driver, send, requests } = fixture(t, {
    catalog: [{ id: model, contextWindow: 128000, maxContextWindow: 400000 }],
  });
  const row = (await driver.models(context)).find((item) => item.id === model);
  assert.equal(row.contextWindow, 400000);
  assert.equal(row.maxContextWindow, 400000);
  for (const headers of [undefined, { "x-codex-context-window": "800000" }]) {
    assert.equal((await send({ input: "hi" }, { headers })).status, 200);
    assert.equal(requests("Prewarm").at(-1).config.model_context_window, 400000);
  }
});

test("the full history is forwarded when it fits the requested extended window", async (t) => {
  const { send, requests } = fixture(t);
  const input = Array.from({ length: 11 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `entry${i} ${"a".repeat(90000)}`,
  }));
  assert.equal((await send({ input })).status, 200);
  const text = requests("AddUserMessage")[0].input.values[0].text.text;
  assert.deepEqual(
    text.match(/entry\d+/g),
    input.map((_, i) => `entry${i}`),
  );
});

for (const [name, input] of [
  ["empty item", [{}]],
  ["file only", [{ role: "user", content: [{ type: "input_file", filename: "file.txt" }] }]],
  ["only instructions", [{ role: "developer", content: "instructions" }]],
]) {
  test(`${name} cannot trigger a synthetic prompt`, async (t) => {
    const { calls, send } = fixture(t);
    assert.equal((await send({ input })).status, 400);
    assert.equal(calls.length, 0);
  });
}

test("a rerouted tool turn accepts the originally selected model only within the same scope", async (t) => {
  const { send, requests } = fixture(t, { first: [reroute, tool] });
  const first = await (await send({ input: "hi", tools })).json();
  assert.equal(first.model, "other-model");
  const body = { tools, input: [result] };
  assert.equal((await send({ ...body, model: "unrelated" })).status, 409);
  assert.equal(
    (await send(body, { scope: { ...context, requestSessionKey: "other" } })).status,
    409,
  );
  assert.equal((await send(body)).status, 200);
  assert.equal(requests("AddUserMessage").length, 1);
  assert.equal(requests("RespondServerRequest").length, 1);
});

test("a rerouted response still belongs to its requested model for chained input", async (t) => {
  const { send, requests } = fixture(t, { first: [reroute, ...finished] });
  const first = await (await send({ input: "hi" })).json();
  assert.equal(first.model, "other-model");
  const body = { input: "next", previous_response_id: first.id };
  assert.equal((await send({ ...body, model: "unrelated" })).status, 409);
  assert.equal((await send(body)).status, 200);
  assert.equal(requests("Resume").length, 1);
});

test("duplicate tool results do not consume the outstanding request", async (t) => {
  const { send, requests } = fixture(t, { first: [tool] });
  assert.equal((await send({ input: "hi", tools })).status, 200);
  assert.equal((await send({ input: [result, result], tools })).status, 409);
  assert.equal(requests("RespondServerRequest").length, 0);
  assert.equal((await send({ input: [result], tools })).status, 200);
  assert.equal(requests("RespondServerRequest").length, 1);
});

test("detached tool recovery requires both permission and matching history", async (t) => {
  const { send, requests } = fixture(t);
  const scope = { ...context, allowDetachedToolContinuation: true };
  const input = [
    ...messages,
    { type: "function_call", name: "weather", call_id: "a", arguments: "{}" },
    result,
    { role: "user", content: "next" },
  ];
  assert.equal((await send({ input, tools })).status, 409);
  assert.equal((await send({ input: [result], tools }, { scope })).status, 409);
  const mismatched = input.map((item) =>
    item === result ? { ...result, call_id: "unrelated" } : item,
  );
  assert.equal((await send({ input: mismatched, tools }, { scope })).status, 409);
  assert.equal(requests("AddUserMessage").length, 0);
  assert.equal((await send({ input, tools }, { scope })).status, 200);
  const sends = requests("AddUserMessage");
  assert.equal(sends.length, 1);
  assert.match(sends[0].input.values[0].text.text, /weather[\s\S]*sunny[\s\S]*next/);
});

test("image-only input survives the empty prompt guard", async (t) => {
  const { send, requests } = fixture(t);
  const url = "data:image/png;base64,AAAA";
  const input = [{ role: "user", content: [{ type: "input_image", image_url: url }] }];
  assert.equal((await send({ input })).status, 200);
  assert.deepEqual(requests("AddUserMessage")[0].input.values, [{ image: { image: { url } } }]);
});

test("a cold driver respects Host model bounds and forwards the explicit schema", async (t) => {
  const { send, requests } = fixture(t);
  const schema = {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  };
  const response = await send(
    {
      input: "check",
      text: { format: { type: "json_schema", name: "check", strict: true, schema } },
    },
    {
      scope: {
        ...context,
        requestModel: { id: model, maxContextWindow: 16000, reasoningEfforts: ["low", "high"] },
      },
      headers: { "x-codex-context-window": "max" },
    },
  );
  assert.equal(response.status, 200);
  assert.ok((requests("Prewarm")[0].config?.model_context_window ?? 16000) <= 16000);
  assert.equal(requests("AddUserMessage")[0].effort, "high");
  assert.deepEqual(requests("AddUserMessage")[0].outputSchema, schema);
});

test("service switches cannot reuse another service's response", async (t) => {
  const { send, requests } = fixture(t);
  const { id } = await (await send({ input: "first" })).json();
  assert.equal(
    (
      await send(
        { input: "next", previous_response_id: id },
        { headers: { "x-codex-aeon-service": "orbit_cca_web" } },
      )
    ).status,
    409,
  );
  assert.equal(
    (await send({ input: "next" }, { headers: { "x-codex-aeon-service": "unknown" } })).status,
    400,
  );
  assert.equal(requests("AddUserMessage").length, 1);
});

test("unaliased LCode host tools always receive post-permissions writable developerInstructions without cloud sandbox flags", async (t) => {
  const hostTools = [
    { type: "function", name: "Read", description: "Read file", parameters: { type: "object" } },
    { type: "function", name: "Edit", description: "Edit file", parameters: { type: "object" } },
    { type: "function", name: "Write", description: "Write file", parameters: { type: "object" } },
    { type: "function", name: "Bash", description: "Run command", parameters: { type: "object" } },
    {
      type: "function",
      name: "BashBatch",
      description: "Run batch commands",
      parameters: { type: "object" },
    },
  ];

  for (const [label, body] of [
    [
      "system instructions",
      {
        instructions: "You are LCode host agent.",
        tools: hostTools,
        input: [{ role: "user", content: "update src/index.ts" }],
      },
    ],
    [
      "developer-role primary prompt (@ai-sdk/openai reasoning mode)",
      {
        tools: hostTools,
        input: [
          { role: "developer", content: "You are LCode host agent." },
          { role: "user", content: "update src/index.ts" },
        ],
      },
    ],
    [
      "minimal tool request without system or developer prompt",
      {
        tools: hostTools,
        input: "update src/index.ts",
      },
    ],
  ]) {
    const { send, requests } = fixture(t);
    const res = await send(body);
    assert.equal(res.status, 200, label);
    const prewarm = requests("Prewarm").at(-1);
    assert.ok(prewarm, label);
    assert.equal(prewarm.sandbox, undefined, label);
    assert.equal(prewarm.approvalPolicy, undefined, label);
    assert.ok(
      typeof prewarm.baseInstructions === "string" && prewarm.baseInstructions.length > 0,
      label,
    );
    assert.ok(
      typeof prewarm.developerInstructions === "string" && prewarm.developerInstructions.length > 0,
      `${label}: developerInstructions must remain populated after cloud permissions header`,
    );
    assert.equal(
      prewarm.baseInstructions.includes("CRITICAL CLIENT HOST DYNAMIC TOOLS"),
      false,
      `${label}: host routing override must not be duplicated into baseInstructions`,
    );
    assert.match(prewarm.developerInstructions, /`Edit`, `Write`, `Bash`, `BashBatch`/);
    assert.match(prewarm.developerInstructions, /sandbox_mode: read-only/);
    assert.match(prewarm.developerInstructions, /Plan mode is active/);

    const registered = prewarm.dynamicTools.values.map((entry) => entry.function);
    const readTool = registered.find((fn) => fn.name === "Read");
    assert.equal(readTool.description, "Read file");
    for (const writableName of ["Edit", "Write", "Bash", "BashBatch"]) {
      const fn = registered.find((entry) => entry.name === writableName);
      assert.ok(fn, `${label}: expected ${writableName}`);
      assert.match(fn.description, /^\[HOST-GOVERNED LOCAL TOOL - writable\/executable/);
    }
  }

  // Pure read-only subagent toolset (e.g. Explore without Edit/Write/Bash) must not advertise absent tools.
  const { send: sendReadOnly, requests: roRequests } = fixture(t);
  const roRes = await sendReadOnly({
    tools: [
      { type: "function", name: "Read", description: "Read", parameters: { type: "object" } },
    ],
    input: "inspect files",
  });
  assert.equal(roRes.status, 200);
  const roPrewarm = roRequests("Prewarm").at(-1);
  assert.ok(roPrewarm.developerInstructions);
  assert.doesNotMatch(roPrewarm.developerInstructions, /`Edit`|`Write`|`Bash`/);
});
