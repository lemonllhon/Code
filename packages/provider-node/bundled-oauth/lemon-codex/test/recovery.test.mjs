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
const failure = (status) => Response.json({ message: "thread not found" }, { status });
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
      if (op === "Attach")
        return new Response((custom ?? complete).map((e) => JSON.stringify(e) + "\n").join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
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
    test(`${chained ? "response ID" : "prefix"} recovers missing ${failed} once using full history`, async (t) => {
      let stale = false;
      const { requests, send } = fixture(t, (op, r) =>
        stale && op === failed && r.threadId === "t-1" ? failure(404) : undefined,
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
      const added = requests.at(-1).request;
      assert.equal(added.threadId, "t-2");
      assert.match(added.input.values[0].text.text, /first[\s\S]+answer[\s\S]+next/);
    });
  }
}
for (const [op, status, delta] of [
  ["Resume", 404, true],
  ["Resume", 403, false],
  ["Attach", 429, false],
  ["AddUserMessage", 404, false],
]) {
  test(`never replay ${op} ${status} with delta=${delta}`, async (t) => {
    let stale = false;
    const { requests, send } = fixture(t, (name) =>
      stale && name === op ? failure(status) : undefined,
    );
    const { id } = await (await send("first")).json();
    stale = true;
    requests.length = 0;
    assert.equal(
      (await send(delta ? "next" : history, { previous_response_id: id })).status,
      status,
    );
    assert.equal(
      requests.some((c) => c.op === "Prewarm"),
      false,
    );
    assert.equal(
      requests.filter((c) => c.op === "AddUserMessage").length,
      Number(op === "AddUserMessage"),
    );
  });
}
test("rerouted model retains original session binding across tool continuation", async (t) => {
  let first = true;
  const { requests, send } = fixture(t, (op) => {
    if (op === "Attach" && first) {
      first = false;
      return [notification("modelRerouted", { turnId: "turn", toModel: "actual-model" }), ...calls];
    }
  });
  const { id, model } = await (await send("first")).json();
  assert.equal(model, "actual-model");
  assert.equal((await send(outputs, { previous_response_id: id, model: "unrelated" })).status, 409);
  const resumed = await send(outputs, { previous_response_id: id });
  assert.equal(resumed.status, 200);
  assert.equal((await resumed.json()).model, "actual-model");
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});
for (const retryAll of [true, false]) {
  test(`only unanswered tool results retried after explicit 503, full batch=${retryAll}`, async (t) => {
    let attach = 0,
      sent = 0;
    const { requests, send, driver } = fixture(t, (op) => {
      if (op === "Attach" && !attach++) return calls;
      if (op === "RespondServerRequest" && ++sent === 2) return failure(503);
    });
    const { id } = await (await send("first")).json();
    const opts = { previous_response_id: id };
    assert.equal((await send([...outputs, outputs[0]], opts)).status, 409);
    assert.equal((await send(outputs, opts)).status, 503);
    assert.equal(driver.hasActiveToolContinuation(), true);
    assert.equal(
      (await send([{ ...outputs[0], output: "different" }, outputs[1]], opts)).status,
      409,
    );
    assert.equal((await send(retryAll ? outputs : outputs.slice(1), opts)).status, 200);
    assert.equal(driver.hasActiveToolContinuation(), false);
    assert.deepEqual(
      requests.filter((c) => c.op === "RespondServerRequest").map((c) => c.request.requestId),
      ["req-a", "req-b", "req-b"],
    );
    assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
  });
}
test("a concurrent duplicate cannot start a separate inference even with detached recovery enabled", async (t) => {
  let attach = 0;
  const blocked = Promise.withResolvers(),
    release = Promise.withResolvers();
  const { requests, send } = fixture(t, async (op) => {
    if (op === "Attach" && !attach++) return calls;
    if (op === "RespondServerRequest") {
      blocked.resolve();
      await release.promise;
    }
  });
  await send("first");
  const active = send(outputs);
  await blocked.promise;
  try {
    assert.equal(
      (await send([...history, ...outputs], {}, { allowDetachedToolContinuation: true })).status,
      409,
    );
  } finally {
    release.resolve();
    await active;
  }
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("a lost tool acknowledgement never triggers a duplicate dispatch", async (t) => {
  let attached = false;
  const { requests, send } = fixture(t, (op) => {
    if (op === "Attach" && !attached) {
      attached = true;
      return calls;
    }
    if (op === "RespondServerRequest") throw new Error("connection lost");
  });
  await send("first");
  assert.equal((await send(outputs)).status, 409);
  assert.equal((await send(outputs)).status, 409);
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 1);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("a missing replacement thread stops at one prewarm and does not submit a prompt", async (t) => {
  let stale = false;
  const { requests, send } = fixture(t, (op) =>
    stale && op === "Attach" ? failure(404) : undefined,
  );
  await send("first");
  stale = true;
  requests.length = 0;
  assert.equal((await send(history)).status, 404);
  assert.deepEqual(
    requests.map((c) => c.op),
    ["Resume", "Attach", "Prewarm", "Attach"],
  );
});

test("an interrupted tool attach can be retried before any results are dispatched", async (t) => {
  let attach = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op !== "Attach") return;
    attach++;
    if (attach === 1) return calls;
    if (attach === 2) return failure(503);
  });
  await send("first");
  assert.equal((await send(outputs)).status, 503);
  assert.equal((await send(outputs)).status, 200);
  assert.equal(requests.filter((c) => c.op === "RespondServerRequest").length, 2);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

test("lost tool thread can restart from a complete history before any tool acknowledgement", async (t) => {
  let attach = 0;
  const { send, requests, driver } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++attach === 1) return calls;
    if (attach === 2) return failure(404);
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
  assert.match(requests.at(-1).request.input.values[0].text.text, /first[\s\S]*weather[\s\S]*sun/);
  assert.equal(driver.hasActiveToolContinuation(), false);
});

for (const toolTurn of [false, true]) {
  test(`missing original user input prevents stale thread replay, tools=${toolTurn}`, async (t) => {
    let attach = 0;
    const { send, requests } = fixture(t, (op) => {
      if (op === "Attach") {
        if (++attach === 1) return toolTurn ? calls : complete;
        if (attach === 2) return failure(404);
      }
    });
    const { id } = await (await send("first")).json();
    const input = toolTurn
      ? [
          ...outputs.map(({ call_id }) => ({ type: "function_call", name: "weather", call_id })),
          ...outputs,
        ]
      : history.slice(1);
    const response = await send(input, { previous_response_id: id });
    assert.equal(response.status, 404);
    assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
  });
}

test("valid compaction summary can replace the original prompt during recovery", async (t) => {
  const { send, requests } = fixture(t, (op) => (op === "Resume" ? failure(404) : undefined));
  const { id } = await (await send("first")).json();
  const response = await send([{ type: "compaction", summary: "first summary" }, history[2]], {
    previous_response_id: id,
  });
  assert.equal(response.status, 200);
  assert.match(requests.at(-1).request.input.values[0].text.text, /first summary[\s\S]*next/);
});

test("detached tools cannot attach to a response with no pending tool turn", async (t) => {
  const { send, requests } = fixture(t, () => undefined);
  const { id } = await (await send("first")).json();
  const input = [
    history[0],
    { type: "function_call", name: "weather", call_id: "a", arguments: "{}" },
    outputs[0],
  ];
  const response = await send(
    input,
    { previous_response_id: id },
    { allowDetachedToolContinuation: true },
  );
  assert.equal(response.status, 409);
  assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
});

for (const [status, invalid] of [
  [200, "<html>offline</html>"],
  [200, "null"],
  [200, "[]"],
  [200, JSON.stringify({ error: { message: "bad gateway" } })],
  [200, JSON.stringify({ success: false })],
  [502, "<html>bad gateway</html>"],
  [503, ""],
  [504, "gateway timeout"],
  [500, "{}"],
  [502, JSON.stringify({ message: " " })],
]) {
  test(`malformed tool acknowledgement is uncertain and cannot be resent: ${status} ${invalid}`, async (t) => {
    let attach = 0;
    const { send, requests } = fixture(t, (op) => {
      if (op === "Attach" && !attach++) return calls;
      if (op === "RespondServerRequest") return new Response(invalid, { status });
    });
    await send("first");
    const first = await send(outputs);
    assert.equal(first.status, 409);
    assert.equal((await first.json()).error.code, "tool_ack_unconfirmed_invalid");
    const conflict = await send(outputs);
    assert.equal(conflict.status, 409);
    assert.equal(conflict.headers.get("x-lcode-driver-error-code"), "tool_ack_unconfirmed_invalid");
    assert.equal((await conflict.json()).error?.code, "tool_ack_unconfirmed_invalid");
    assert.deepEqual(
      requests.filter((c) => c.op === "RespondServerRequest").map((c) => c.request.requestId),
      ["req-a"],
    );
    assert.equal(requests.filter((c) => c.op === "AddUserMessage").length, 1);
  });
}

test("tool_choice=none or cleared tools[] on full-history tool continuation retires parked tool thread and replays without dynamicTools", async (t) => {
  let attach = 0;
  const { send, requests, driver } = fixture(t, (op) => {
    if (op === "Attach" && !attach++) return calls;
  });
  await send("first", { tools });
  assert.equal(driver.hasActiveToolContinuation(), true);

  const fullHistory = [
    { role: "user", content: "first" },
    ...["a", "b"].map((call_id) => ({
      type: "function_call",
      name: "weather",
      call_id,
      arguments: "{}",
    })),
    ...outputs,
    {
      role: "developer",
      content: "Final turn budget reached (18 steps). Do NOT call any more tools.",
    },
  ];
  const wrapUp = await send(fullHistory, { tools, tool_choice: "none" });
  assert.equal(wrapUp.status, 200);
  assert.equal(driver.hasActiveToolContinuation(), false);
  assert.equal(
    requests.filter((c) => c.op === "RespondServerRequest").length,
    0,
    "must not resume tool-registered thread via RespondServerRequest when tool_choice=none",
  );
  const startReqs = requests.filter((c) => c.op === "StartThread" || c.op === "Prewarm");
  const lastAdd = requests.filter((c) => c.op === "AddUserMessage").at(-1);
  assert.ok(lastAdd);
  assert.equal(
    (startReqs.at(-1)?.request?.dynamicTools?.values ?? []).length,
    0,
    "wrap-up thread must register zero dynamicTools",
  );

  // Subsequent tools=[] rescue with allowDetachedToolContinuation=true after pending retirement must also succeed 200
  const rescue = await send(
    [
      ...fullHistory,
      {
        role: "user",
        content:
          "Your previous tool call(s) were blocked because the turn budget is exhausted. Do NOT call any tools.",
      },
    ],
    { tools: [] },
    { allowDetachedToolContinuation: true },
  );
  assert.equal(rescue.status, 200);
});
