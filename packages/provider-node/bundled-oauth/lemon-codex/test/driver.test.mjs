import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDriver } from "../index.mjs";

const base = "https://codex-cloud-backend.chatgpt.com/v1";
const context = { connectionId: "test", requestSessionKey: "session" };
const model = "test-model";
const request = (path, body) =>
  new Request(`${base}/${path}`, { method: "POST", body: JSON.stringify({ model, ...body }) });
const notification = (type, params) => ({ result: { notification: { [type]: { params } } } });
const message = notification("itemAgentMessageDelta", { delta: "hello", turnId: "turn" });
const completed = notification("turnCompleted", {
  turn: { id: "turn", status: "TURN_STATUS_COMPLETED" },
});
const tool = (id) => ({
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: `req-${id}` },
        params: { turnId: "turn", callId: id, tool: "weather", arguments: "{}" },
      },
    },
  },
});
function fixture(handler = () => undefined) {
  const calls = [];
  const authorizations = [];
  const oauth = {
    codex: {
      async methods() {
        return ["browser", "device", "local", "files", "import"].map((id) => ({
          id,
          type: "oauth",
        }));
      },
      async authorize(method) {
        authorizations.push(method);
        return { method: "auto" };
      },
      async fresh(context) {
        context.signal.throwIfAborted();
        return { access: "fixture", accountId: "demo", identityKey: "demo-id" };
      },
    },
  };
  async function fetch(url, init) {
    assert.equal(url, "https://codex-cloud-backend.chatgpt.com/grpc");
    assert.equal(init.redirect, "error");
    init.signal?.throwIfAborted();
    const { method, request } = JSON.parse(init.body);
    const op = method.split("/").at(-1);
    calls.push({ op, request });
    const result = await handler(op, request, init, calls);
    if (result instanceof Response) return result;
    if (op === "Attach")
      return new Response(
        (result || [message, completed]).map((e) => JSON.stringify(e) + "\n").join(""),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    if (op === "Prewarm") return Response.json({ thread: { id: `t-${calls.length}` } });
    if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
    return Response.json(result || {});
  }
  const driver = createDriver({ fetch, oauth });
  return { driver, calls, authorizations };
}
test("standalone manifest includes only the LCode runtime closure", async () => {
  const pkg = JSON.parse(await readFile(new URL("../lcode-oauth.json", import.meta.url), "utf8"));
  assert.equal(pkg.id, "lemon-codex");
  assert.equal(pkg.name, "Lemon Codex");
  assert.equal(pkg.schemaVersion, 1);
  assert.ok(pkg.files.includes(pkg.entry));
  for (const name of pkg.files) {
    const code = await readFile(new URL("../" + name, import.meta.url), "utf8");
    assert.doesNotMatch(
      code,
      /auth\.json|node:fs|node:http|node:child_process|danger_full_access|ASK_FOR_APPROVAL_STRING_NEVER/i,
    );
  }
});
test("authorization uses only interactive host methods", async () => {
  const { driver, authorizations } = fixture();
  assert.deepEqual(
    (await driver.methods()).map((x) => x.id),
    ["browser", "device"],
  );
  await driver.authorize("browser", {}, new AbortController().signal);
  await assert.rejects(driver.authorize("local", {}, new AbortController().signal));
  assert.deepEqual(authorizations, ["browser"]);
  await driver.dispose();
});
test("live catalog and rate limits expose LCode fields", async () => {
  const { driver } = fixture((op) =>
    op === "ListModels"
      ? {
          data: {
            values: [
              {
                id: model,
                displayName: "Test",
                contextWindow: 300000,
                supportedReasoningEfforts: { values: [{ reasoningEffort: "xhigh" }] },
                serviceTiers: { values: ["fast", "flex"] },
              },
              { id: "hidden", hidden: true },
            ],
          },
        }
      : {
          rateLimits: {
            planType: "PLAN_TYPE_PLUS",
            primary: { windowDurationMins: 300, usedPercent: 30, resetsAt: 1900000000 },
            secondary: { windowDurationMins: 10080, usedPercent: 0 },
          },
        },
  );
  const rows = await driver.models(context);
  const row = rows.find((x) => x.id === model);
  assert.equal(row.baseURL, base);
  assert.equal(row.protocol, "openai-responses");
  assert.deepEqual(row.reasoningEfforts, ["xhigh"]);
  assert.equal(row.contextWindow, 300000);
  assert.deepEqual(row.serviceTiers, ["priority", "flex"]);
  assert.equal(
    rows.some((x) => x.id === "hidden"),
    false,
  );
  const { plan, windows } = await driver.quota(context);
  assert.equal(plan, "Plus");
  assert.deepEqual(
    windows.map((w) => [w.name, w.used]),
    [
      ["5h", 30],
      ["7d", 0],
    ],
  );
  await driver.dispose();
});
for (const [path, data, expected] of [
  ["responses", { input: "hi" }, "response.completed"],
  ["chat/completions", { messages: [{ role: "user", content: "hi" }] }, "[DONE]"],
  ["messages", { messages: [{ role: "user", content: "hi" }] }, "message_stop"],
]) {
  for (const stream of [false, true])
    test(`${path} with stream=${stream}`, async () => {
      const { driver, calls } = fixture();
      const response = await driver.fetch(
        request(path, { ...data, stream, service_tier: "priority", reasoning_effort: "high" }),
        context,
      );
      const body = await response.text();
      assert.equal(response.status, 200, body);
      assert.ok(body.includes("hello"), body);
      if (stream) assert.ok(body.includes(expected), body);
      const sends = calls.filter((x) => x.op === "AddUserMessage");
      assert.equal(sends.length, 1);
      assert.equal(sends[0].request.serviceTier.string, "fast");
      assert.ok(
        calls
          .filter((x) => x.op === "Prewarm")
          .every((x) => !x.request.sandbox && !x.request.approvalPolicy),
      );
      await driver.dispose();
    });
}
test("two parallel calls resume the in-memory tool turn without a second inference", async () => {
  let first = true;
  const { driver, calls } = fixture((op) => {
    if (op === "Attach" && first) {
      first = false;
      return [tool("one"), tool("two")];
    }
  });
  const tools = [
    { type: "function", name: "weather", parameters: { type: "object", properties: {} } },
  ];
  const firstResult = await (
    await driver.fetch(request("responses", { input: "hi", tools }), context)
  ).json();
  const outputs = firstResult.output
    .filter((x) => x.type === "function_call")
    .map((x) => ({ type: "function_call_output", call_id: x.call_id, output: "sunny" }));
  assert.equal(outputs.length, 2);
  assert.equal(driver.hasActiveToolContinuation(), true);
  let notified = 0;
  const stop = driver.onToolContinuationIdle(() => {
    notified++;
  });
  const reply = await driver.fetch(
    request("responses", { input: outputs, tools, previous_response_id: firstResult.id }),
    context,
  );
  assert.match(await reply.text(), /hello/);
  assert.equal(calls.filter((x) => x.op === "AddUserMessage").length, 1);
  assert.equal(calls.filter((x) => x.op === "RespondServerRequest").length, 2);
  assert.equal(driver.hasActiveToolContinuation(), false);
  assert.equal(notified, 1);
  stop();
  await driver.dispose();
});
test("previous_response_id does not move to another workspace or model", async () => {
  const { driver, calls } = fixture();
  const { id } = await (
    await driver.fetch(request("responses", { input: "hello" }), context)
  ).json();
  const req = () => request("responses", { input: "again", previous_response_id: id });
  assert.equal((await driver.fetch(req(), { ...context, requestSessionKey: "other" })).status, 409);
  assert.equal(
    (
      await driver.fetch(
        request("responses", { input: "again", model: "else", previous_response_id: id }),
        context,
      )
    ).status,
    409,
  );
  assert.equal((await driver.fetch(req(), context)).status, 200);
  assert.equal(calls.filter((x) => x.op === "Resume").length, 1);
  await driver.dispose();
});
test("admission rejection is forwarded and not retried", async () => {
  const { driver, calls } = fixture((op) =>
    op === "AddUserMessage" ? Response.json({ message: "Denied" }, { status: 403 }) : undefined,
  );
  const response = await driver.fetch(request("responses", { input: "hi" }), context);
  assert.equal(response.status, 403);
  assert.equal(calls.filter((x) => x.op === "AddUserMessage").length, 1);
  await driver.dispose();
});
test("invalid destinations and malformed input cannot dispatch", async () => {
  const { driver, calls } = fixture();
  for (const req of [
    new Request("https://example.com/v1/responses", { method: "POST" }),
    request("other", {}),
    new Request(`${base}/responses`, { method: "POST", body: "{" }),
  ])
    assert.ok((await driver.fetch(req, context)).status >= 400);
  assert.equal(calls.length, 0);
  await driver.dispose();
  await assert.rejects(driver.models(context), { name: "AbortError" });
});
test("dispose cancels an in-flight model fetch", async () => {
  const started = Promise.withResolvers();
  const { driver } = fixture(
    (op, req, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        started.resolve();
      }),
  );
  const loading = driver.models(context);
  await started.promise;
  await driver.dispose();
  await assert.rejects(loading, { name: "AbortError" });
});
test("provider errors never trigger image fallback and truncated streams do not finish successfully", async () => {
  const urls = [];
  const driver = createDriver({
    fetch: async (url) => {
      urls.push(url);
      return Response.json({ error: { message: "denied" } }, { status: 403 });
    },
    oauth: { codex: { fresh: async () => ({ access: "fake" }) } },
  });
  const res = await driver.fetch(
    request("images/generations", { model: "gpt-image-2", prompt: "test" }),
    context,
  );
  assert.equal(res.status, 403);
  assert.deepEqual(urls, ["https://chatgpt.com/backend-api/codex/images/generations"]);
  await driver.dispose();
  const interrupted = fixture((op) => (op === "Attach" ? [message] : undefined));
  const incomplete = await interrupted.driver.fetch(
    request("responses", { input: "hello" }),
    context,
  );
  assert.equal(incomplete.status, 502);
  await interrupted.driver.dispose();
});
test("catalog fallback is flagged and a rejected account cannot receive it", async () => {
  const bad = fixture(() => Response.json({ error: "nope" }, { status: 401 }));
  await assert.rejects(bad.driver.modelCatalog(context), { httpStatus: 401 });
  await bad.driver.dispose();
  const offline = fixture(() => Response.json({ error: "unavailable" }, { status: 503 }));
  const result = await offline.driver.modelCatalog(context);
  assert.equal(result.fallback, true);
  assert.ok(result.models.length > 1);
  for (const id of ["gpt-6.3-astra", "gpt-6.3-astra-fast"])
    assert.ok(!result.models.some((m) => m.id === id));
  await offline.driver.dispose();
});
test("private reasoning deltas do not become user-visible summaries", async () => {
  const { driver } = fixture((op) =>
    op === "Attach"
      ? [
          notification("itemReasoningTextDelta", { delta: "private-reasoning" }),
          notification("itemReasoningSummaryTextDelta", { delta: "public summary" }),
          message,
          completed,
        ]
      : undefined,
  );
  const body = await (await driver.fetch(request("responses", { input: "hello" }), context)).text();
  assert.ok(body.includes("public summary"));
  assert.equal(body.includes("private-reasoning"), false);
  await driver.dispose();
});
test("an empty prompt cannot be routed as a synthetic billable turn", async () => {
  const { driver, calls } = fixture();
  for (const [path, body] of [
    ["responses", { input: [] }],
    ["messages", { messages: [] }],
    ["chat/completions", {}],
  ])
    assert.equal((await driver.fetch(request(path, body), context)).status, 400);
  assert.equal(calls.length, 0);
  await driver.dispose();
});

test("a live empty catalog and explicit empty capabilities do not advertise extra access", async () => {
  const empty = fixture(() => ({ data: { values: [] } }));
  assert.deepEqual(await empty.driver.modelCatalog(context), { models: [], fallback: false });
  await empty.driver.dispose();
  const restricted = fixture(() => ({
    data: {
      values: [
        {
          id: "basic",
          contextWindow: 16000,
          serviceTiers: { values: [] },
          supportedReasoningEfforts: { values: [] },
        },
      ],
    },
  }));
  const [row] = await restricted.driver.models(context);
  assert.deepEqual(row.reasoningEfforts, []);
  assert.deepEqual(row.serviceTiers, []);
  assert.equal(row.reasoning, false);
  assert.equal(row.maxContextWindow, 16000);
  await restricted.driver.dispose();
});

test("tool-call output can continue Chat and Messages without replaying the prompt", async () => {
  for (const [path, body, reply] of [
    [
      "chat/completions",
      {
        tools: [
          {
            type: "function",
            function: { name: "weather", parameters: { type: "object", properties: {} } },
          },
        ],
      },
      [{ role: "tool", tool_call_id: "one", content: "clear" }],
    ],
    [
      "messages",
      { tools: [{ name: "weather", input_schema: { type: "object", properties: {} } }] },
      [{ role: "user", content: [{ type: "tool_result", tool_use_id: "one", content: "clear" }] }],
    ],
  ]) {
    let first = true;
    const { driver, calls } = fixture((op) => {
      if (op === "Attach" && first) {
        first = false;
        return [tool("one")];
      }
    });
    const result = await driver.fetch(
      request(path, { messages: [{ role: "user", content: "weather?" }], ...body }),
      context,
    );
    assert.match(await result.text(), /weather/);
    assert.equal(driver.hasActiveToolContinuation(), true);
    const wrong = await driver.fetch(request(path, { ...body, messages: reply }), {
      ...context,
      requestSessionKey: "other",
    });
    assert.equal(wrong.status, 409);
    assert.equal(driver.hasActiveToolContinuation(), true);
    const next = await driver.fetch(request(path, { ...body, messages: reply }), context);
    assert.match(await next.text(), /hello/);
    assert.equal(calls.filter((x) => x.op === "AddUserMessage").length, 1);
    assert.equal(calls.filter((x) => x.op === "RespondServerRequest").length, 1);
    await driver.dispose();
  }
});
test("all Host models share its primary protocol including image generation", async () => {
  const { driver } = fixture(() => ({ data: { values: [{ id: model }] } }));
  const rows = await driver.models(context);
  assert.ok(rows.some((x) => x.id === "gpt-image-2"));
  assert.ok(rows.every((row) => row.protocol === "openai-responses"));
  await driver.dispose();
});
