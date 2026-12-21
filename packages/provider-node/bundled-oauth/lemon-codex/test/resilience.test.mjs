import assert from "node:assert/strict";
import test from "node:test";
import { createDriver } from "../index.mjs";
import { ASB_BASE_URL } from "../lib/constants.mjs";

const notification = (type, params) => ({ result: { notification: { [type]: { params } } } });
const complete = [
  notification("itemAgentMessageDelta", { delta: "answer", turnId: "turn" }),
  notification("turnCompleted", { turn: { id: "turn", status: "TURN_STATUS_COMPLETED" } }),
];
const tools = [
  { type: "function", name: "weather", parameters: { type: "object", properties: {} } },
];
const history = [
  { role: "user", content: "first" },
  { role: "assistant", content: "answer" },
  { role: "user", content: "next" },
];
const calls = ["a", "b"].map((callId) => ({
  result: {
    serverRequest: {
      itemToolCall: {
        id: { string: `req-${callId}` },
        params: { callId, turnId: "turn", tool: "weather", arguments: "{}" },
      },
    },
  },
}));
const outputs = ["a", "b"].map((call_id) => ({
  type: "function_call_output",
  call_id,
  output: "sun",
}));

function fixture(t, intercept, driverOpts = {}) {
  const requests = [];
  let threads = 0;
  const driver = createDriver({
    oauth: { codex: { fresh: async () => ({ access: "fixture" }) } },
    ...driverOpts,
    async fetch(_, init) {
      const { method, request } = JSON.parse(init.body);
      const op = method.split("/").at(-1);
      requests.push({ op, request });
      const custom = await intercept(op, request);
      if (custom instanceof Response) return custom;
      if (op === "Prewarm") return Response.json({ thread: { id: `t-${++threads}` } });
      if (op === "AddUserMessage") return Response.json({ turn: { id: "turn" } });
      if (op === "Attach") {
        return new Response((custom ?? complete).map((e) => JSON.stringify(e) + "\n").join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return Response.json(custom ?? {});
    },
  });
  t.after(() => driver.dispose());
  return {
    driver,
    requests,
    send: (input, extra = {}, context = {}) =>
      driver.fetch(
        new Request(`${ASB_BASE_URL}/v1/responses`, {
          method: "POST",
          body: JSON.stringify({ model: "test-model", tools, input, ...extra }),
        }),
        { connectionId: "test", requestSessionKey: "session", ...context },
      ),
  };
}

for (const chained of [false, true]) {
  for (const failed of ["Resume", "Attach"]) {
    test(`${chained ? "response ID" : "prefix"} recovers HTTP 400 thread-not-found on ${failed} once using full history`, async (t) => {
      let stale = false;
      const { requests, send } = fixture(t, (op, r) =>
        stale && op === failed && r.threadId === "t-1"
          ? Response.json({ message: `thread not found: ${r.threadId}` }, { status: 400 })
          : undefined,
      );
      const { id } = await (await send("first")).json();
      stale = true;
      requests.length = 0;
      const response = await send(history, {
        stream: true,
        ...(chained ? { previous_response_id: id } : {}),
      });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /response.completed/);
      assert.deepEqual(
        requests.map((c) => c.op),
        [
          "Resume",
          ...(failed === "Attach" ? ["Attach"] : []),
          "Prewarm",
          "Attach",
          "AddUserMessage",
        ],
      );
      assert.equal(requests.at(-1).request.threadId, "t-2");
    });
  }
}

test("lost tool thread returning HTTP 400 thread-not-found on Attach restarts once from complete history", async (t) => {
  let attach = 0;
  const { send, requests } = fixture(t, (op, r) => {
    if (op !== "Attach") return;
    if (++attach === 1) return calls;
    if (attach === 2) {
      return Response.json({ message: `thread not found: ${r.threadId}` }, { status: 400 });
    }
  });
  const { id } = await (await send("first")).json();
  const full = [
    history[0],
    ...outputs.map(({ call_id }) => ({
      type: "function_call",
      name: "weather",
      arguments: "{}",
      call_id,
    })),
    ...outputs,
  ];
  const response = await send(full, { previous_response_id: id });
  assert.equal(response.status, 200);
  assert.deepEqual(
    requests.slice(3).map((c) => c.op),
    ["Attach", "Prewarm", "Attach", "AddUserMessage"],
  );
});

for (const [label, op, body, delta] of [
  ["generic HTTP 400 on Resume", "Resume", { message: "invalid parameter" }, false],
  [
    "HTTP 400 thread-not-found on delta Resume",
    "Resume",
    { message: "thread not found: t-1" },
    true,
  ],
  [
    "HTTP 400 thread-not-found on AddUserMessage",
    "AddUserMessage",
    { message: "thread not found: t-1" },
    false,
  ],
]) {
  test(`never replay ${label}`, async (t) => {
    let stale = false;
    const { requests, send } = fixture(t, (name) =>
      stale && name === op ? Response.json(body, { status: 400 }) : undefined,
    );
    const { id } = await (await send("first")).json();
    stale = true;
    requests.length = 0;
    const res = await send(delta ? "next" : history, { previous_response_id: id });
    assert.equal(res.status, 400);
    assert.equal(
      requests.some((c) => c.op === "Prewarm"),
      false,
    );
  });
}

test("Path 1 Attach retries once on transient EOF without surfacing 502 or cold replaying", async (t) => {
  let attach = 0;
  const { send, requests } = fixture(t, (op) => {
    if (op !== "Attach") return;
    attach += 1;
    if (attach === 1) return calls;
    if (attach === 2) throw new Error("io: unexpected end of file");
  });
  await send("first");
  const res = await send(outputs);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /answer/);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
  assert.equal(requests.filter((c) => c.op === "Attach").length, 3);
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 2);
});

test("read-only Resume, Prewarm, ListModels, and ReadAccountRateLimits retry once on transient transport EOF", async (t) => {
  const dropped = new Set();
  const { driver, send, requests } = fixture(t, (op) => {
    if (
      ["Prewarm", "Resume", "ListModels", "ReadAccountRateLimits"].includes(op) &&
      !dropped.has(op)
    ) {
      dropped.add(op);
      throw new Error("io: peer closed connection without sending TLS close_notify");
    }
    if (op === "ListModels") {
      return { data: { values: [{ id: "test-model", displayName: "Test" }] } };
    }
    if (op === "ReadAccountRateLimits") {
      return {
        rateLimits: {
          planType: "PLAN_TYPE_PRO",
          primary: { windowDurationMins: 300, usedPercent: 10, resetsAt: 1900000000 },
        },
      };
    }
  });
  const catalog = await driver.modelCatalog({ connectionId: "test" });
  assert.equal(catalog.fallback, false);
  const quota = await driver.quota({ connectionId: "test" });
  assert.equal(quota.plan, "Pro");
  const first = await send("first");
  assert.equal(first.status, 200);
  const second = await send(history);
  assert.equal(second.status, 200);
  for (const op of ["ListModels", "ReadAccountRateLimits", "Prewarm", "Resume"]) {
    assert.equal(
      requests.filter((c) => c.op === op).length,
      2,
      `expected exactly one transient retry for ${op}`,
    );
  }
});

test("write RPC AddUserMessage never retries on transient transport EOF", async (t) => {
  const { send, requests } = fixture(t, (op) => {
    if (op === "AddUserMessage") throw new Error("io: unexpected end of file");
  });
  const res = await send("first");
  assert.equal(res.status, 502);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("unconfirmed tool turn reports the first transport failure and releases after guard window", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
  let attach = 0;
  let idleFired = 0;
  const { driver, send, requests } = fixture(
    t,
    (op) => {
      if (op === "Attach" && !attach++) return calls;
      if (op === "RespondServerRequest") throw new Error("io: unexpected end of file");
    },
    { unconfirmedPendingTtlMs: 30_000 },
  );
  driver.onToolContinuationIdle(() => {
    idleFired += 1;
  });
  await send("first");
  const first = await send(outputs, { stream: true });
  assert.equal(first.status, 409);
  const firstBody = await first.json();
  assert.equal(firstBody.error.code, "tool_ack_unconfirmed_transport");
  assert.match(firstBody.error.message, /30 秒/);
  assert.doesNotMatch(firstBody.error.message, /unexpected end/);
  assert.equal(driver.hasActiveToolContinuation(), true);

  const fullHistory = [
    history[0],
    ...outputs.map(({ call_id }) => ({
      type: "function_call",
      name: "weather",
      arguments: "{}",
      call_id,
    })),
    ...outputs,
  ];
  for (const [elapsed, wait] of [
    [8_500, 22],
    [14_700, 7],
    [6_799, 1],
  ]) {
    t.mock.timers.tick(elapsed);
    const conflict = await send(fullHistory, {}, { allowDetachedToolContinuation: true });
    assert.equal(conflict.status, 409);
    const { error } = await conflict.json();
    assert.equal(error.code, firstBody.error.code);
    assert.equal(error.message, firstBody.error.message.replace("30 秒", wait + " 秒"));
    assert.equal(driver.hasActiveToolContinuation(), true);
  }
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 1);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);

  t.mock.timers.tick(2);
  assert.equal(driver.hasActiveToolContinuation(), false);
  assert.ok(idleFired >= 1, "expected idle notification after unconfirmed guard window elapsed");

  const recovered = await send(fullHistory, {}, { allowDetachedToolContinuation: true });
  assert.equal(recovered.status, 200);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 2);
});

test("detached Responses recovery tolerates assistant commentary interleaved with or after function_call", async (t) => {
  const { send, requests } = fixture(t, () => undefined);
  const withCommentary = [
    { role: "user", content: "check weather" },
    { type: "function_call", name: "weather", arguments: "{}", call_id: "a" },
    { role: "assistant", content: "Checking the second location too." },
    { type: "function_call", name: "weather", arguments: "{}", call_id: "b" },
    { role: "assistant", content: "Waiting for tool outputs." },
    ...outputs,
  ];
  const okRes = await send(withCommentary, {}, { allowDetachedToolContinuation: true });
  assert.equal(okRes.status, 200);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);

  const brokenBatch = [
    { role: "user", content: "check weather" },
    { type: "function_call", name: "weather", arguments: "{}", call_id: "a" },
    { role: "user", content: "intervening user turn" },
    outputs[0],
  ];
  const conflict = await send(brokenBatch, {}, { allowDetachedToolContinuation: true });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error?.code, "continuation_conflict");
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("response body errors with connection codes never allow a second tool acknowledgement", async (t) => {
  let attach = 0;
  const { send, requests } = fixture(t, (op) => {
    if (op === "Attach" && !attach++) return calls;
    if (op === "RespondServerRequest") {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.error(Object.assign(new Error("read ENETUNREACH"), { code: "ENETUNREACH" }));
          },
        }),
      );
    }
  });
  await send("first");
  const first = await send(outputs);
  assert.equal(first.status, 409);
  assert.equal((await first.json()).error.code, "tool_ack_unconfirmed_read");
  const conflict = await send(outputs);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "tool_ack_unconfirmed_read");
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 1);
});

for (const errMsg of ["PRE_SEND: timeout: connect", "timeout: connect"]) {
  test(`pre-send tool-ack failure (${errMsg}) keeps active turn alive so retry resumes without 409`, async (t) => {
    let attach = 0;
    let respondCount = 0;
    const { driver, send, requests } = fixture(t, (op) => {
      if (op === "Attach" && !attach++) return calls;
      if (op === "RespondServerRequest") {
        respondCount += 1;
        // 仅第一次发包前建连超时失败；第二项或第二次重试恢复成功（同时验证部分确认后不重发第一项）
        if (respondCount === 2) throw new Error(errMsg);
      }
    });
    await send("first");
    const failed = await send(outputs);
    assert.equal(failed.status, 502);
    assert.equal(failed.headers.get("x-lcode-rate-limit-scope"), "request");
    assert.equal(driver.hasActiveToolContinuation(), true);

    const resumed = await send(outputs);
    assert.equal(resumed.status, 200);
    assert.match(await resumed.text(), /answer/);
    assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
    assert.equal(
      requests.filter((c) => c.op === "RespondServerRequest").length,
      3,
      "first call answered once, second call retried once after pre-send connect timeout",
    );
    assert.equal(driver.hasActiveToolContinuation(), false);
  });
}
