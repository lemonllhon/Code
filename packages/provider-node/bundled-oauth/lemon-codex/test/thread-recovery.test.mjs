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
  test(`HTTP 400 unknown thread on ${chained ? "chained" : "prefix"} Attach evicts dead thread and recovers once`, async (t) => {
    let stale = false;
    const { requests, send } = fixture(t, (op, r) =>
      stale && op === "Attach" && r.threadId === "t-1"
        ? Response.json(
            { message: "Client specified an invalid argument: unknown thread: t-1" },
            { status: 400 },
          )
        : undefined,
    );
    const { id } = await (await send("first")).json();
    stale = true;
    requests.length = 0;
    const res = await send(history, chained ? { previous_response_id: id } : {});
    assert.equal(res.status, 200);
    assert.deepEqual(
      requests.map((c) => c.op),
      ["Resume", "Attach", "Prewarm", "Attach", "AddUserMessage"],
    );
    assert.equal(requests.at(-1).request.threadId, "t-2");
  });
}

test("HTTP 400 unknown thread on fresh prewarmed Attach recovers once and stops if replacement also fails", async (t) => {
  let attachCalls = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op === "Attach" && ++attachCalls === 1) {
      return Response.json(
        { message: "Client specified an invalid argument: unknown thread: t-1" },
        { status: 400 },
      );
    }
  });
  const okRes = await send("first");
  assert.equal(okRes.status, 200);
  assert.deepEqual(
    requests.map((c) => c.op),
    ["Prewarm", "Attach", "Prewarm", "Attach", "AddUserMessage"],
  );

  // If replacement thread also fails Attach with unknown thread, stop at one replacement prewarm.
  const { requests: failReqs, send: sendFail } = fixture(t, (op) =>
    op === "Attach"
      ? Response.json({ message: "unknown thread: dead" }, { status: 400 })
      : undefined,
  );
  const failRes = await sendFail("first");
  assert.equal(failRes.status, 400);
  assert.deepEqual(
    failReqs.map((c) => c.op),
    ["Prewarm", "Attach", "Prewarm", "Attach"],
  );
});

test("HTTP 400 unknown thread on AddUserMessage never replays", async (t) => {
  const { requests, send } = fixture(t, (op) =>
    op === "AddUserMessage"
      ? Response.json(
          { message: "Client specified an invalid argument: unknown thread: t-1" },
          { status: 400 },
        )
      : undefined,
  );
  const res = await send("first");
  assert.equal(res.status, 400);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("RespondServerRequest 404 pending server request not found cold-replays once only when zero calls answered", async (t) => {
  let attach = 0;
  const { driver, requests, send } = fixture(t, (op) => {
    if (op === "Attach" && !attach++) return calls;
    if (op === "RespondServerRequest") {
      return Response.json(
        { message: "Some requested entity was not found: pending server request not found" },
        { status: 404 },
      );
    }
  });
  await send("first");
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
  const res = await send(fullHistory);
  assert.equal(res.status, 200);
  assert.equal(driver.hasActiveToolContinuation(), false);
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 1);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 2);

  // If the first call already succeeded and the second call returns 404, never duplicate-replay.
  let attach2 = 0;
  let respond2 = 0;
  const { requests: reqs2, send: send2 } = fixture(t, (op) => {
    if (op === "Attach" && !attach2++) return calls;
    if (op === "RespondServerRequest" && ++respond2 === 2) {
      return Response.json(
        { message: "Some requested entity was not found: pending server request not found" },
        { status: 404 },
      );
    }
  });
  await send2("first");
  const partialFail = await send2(fullHistory);
  assert.equal(partialFail.status, 404);
  assert.equal(reqs2.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("stale idle pending turn retires on detached full-history recovery after rewind/mismatch or model switch", async (t) => {
  let attach = 0;
  let respond = 0;
  const { driver, requests, send } = fixture(t, (op) => {
    if (op === "Attach" && !attach++) return calls;
    // Call 1 answered, Call 2 fails with explicit 503 -> leaves idle pending with call 1 answered.
    if (op === "RespondServerRequest" && ++respond === 2) {
      return Response.json({ message: "overloaded" }, { status: 503 });
    }
  });
  const { id } = await (await send("first")).json();
  assert.equal((await send(outputs, { previous_response_id: id })).status, 503);
  assert.equal(driver.hasActiveToolContinuation(), true);

  // Simulate rewind/edit leaving only call "a" (or modified answered output) + new user turn.
  const mismatchedHistory = [
    history[0],
    { type: "function_call", name: "weather", arguments: "{}", call_id: "a" },
    outputs[0],
    { role: "user", content: "continue with new instructions" },
  ];

  // Without allowDetachedToolContinuation, mismatched pending still fails closed 409.
  const withoutPermission = await send(mismatchedHistory);
  assert.equal(withoutPermission.status, 409);
  assert.equal((await withoutPermission.json()).error?.code, "continuation_conflict");

  // With explicit previous_response_id chain, still fails closed 409 even if detached flag is set.
  const withChain = await send(
    mismatchedHistory,
    { previous_response_id: id },
    { allowDetachedToolContinuation: true },
  );
  assert.equal(withChain.status, 409);

  // With allowDetachedToolContinuation=true and no chain, retires idle stale pending and recovers 200.
  const recovered = await send(mismatchedHistory, {}, { allowDetachedToolContinuation: true });
  assert.equal(recovered.status, 200);
  assert.equal(driver.hasActiveToolContinuation(), false);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 2);

  // Cross-model switch after parked tool turn also retires idle pending when detached recovery is authorized.
  let attach2 = 0;
  const {
    driver: d2,
    requests: reqs2,
    send: send2,
  } = fixture(t, (op) => {
    if (op === "Attach" && !attach2++) return calls;
  });
  await send2("first");
  assert.equal(d2.hasActiveToolContinuation(), true);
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
  assert.equal((await send2(fullHistory, { model: "other-model" })).status, 409);
  const switched = await send2(
    fullHistory,
    { model: "other-model" },
    { allowDetachedToolContinuation: true },
  );
  assert.equal(switched.status, 200);
  assert.equal(d2.hasActiveToolContinuation(), false);
  assert.equal(reqs2.filter((c) => c.op === "AddUserMessage").length, 2);
});
