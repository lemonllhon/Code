import assert from "node:assert/strict";
import test from "node:test";
import { calls, outputs, complete, notification, fixture } from "./thread-fixture.mjs";

const missingThread = () =>
  Response.json({ message: "unknown thread: private-thread-id" }, { status: 400 });

test("after dispatch a missing reattach resumes only the original turn and filters stale events", async (t) => {
  let n = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op === "Resume") return { thread: { id: "t-1" } };
    if (op !== "Attach") return;
    if (++n === 1) return [];
    if (n === 2) return missingThread();
    return [
      notification("itemAgentMessageDelta", { delta: "stale", turnId: "prior" }),
      notification("itemAgentMessageDelta", { delta: "unattributed" }),
      notification("itemAgentMessageDelta", { delta: "wrong", threadId: "other", turnId: "turn" }),
      notification("turnCompleted", { turn: { id: "prior", status: "TURN_STATUS_COMPLETED" } }),
      ...complete,
    ];
  });
  const res = await send("first");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).output.at(-1).content[0].text, "answer");
  assert.deepEqual(
    requests.map((r) => r.op),
    ["Prewarm", "Attach", "AddUserMessage", "Attach", "Resume", "Attach"],
  );
  assert.ok(requests.slice(1).every((r) => r.request.threadId === "t-1"));
});

test("read failure after tool acknowledgement resumes without resending results", async (t) => {
  let n = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++n === 1) return calls;
    if (n === 2)
      return new Response(
        new ReadableStream({
          start(c) {
            c.error(new Error("reset"));
          },
        }),
        {
          headers: { "content-type": "application/x-ndjson" },
        },
      );
    if (n === 3) return missingThread();
  });
  await send("first");
  const sse = await (await send(outputs, { stream: true })).text();
  assert.match(sse, /response\.completed/);
  assert.match(sse, /answer/);
  assert.deepEqual(
    requests.map((r) => r.op),
    [
      "Prewarm",
      "Attach",
      "AddUserMessage",
      "Attach",
      "RespondServerRequest",
      "RespondServerRequest",
      "Attach",
      "Resume",
      "Attach",
    ],
  );
  assert.notDeepEqual(requests[4].request, requests[5].request);
});

for (const reason of ["no turn id", "other thread", "missing again", "empty", "failed resume"]) {
  test(`cannot confirm admitted turn: ${reason} stops observation without replay or ID disclosure`, async (t) => {
    let n = 0;
    const { requests, send } = fixture(t, (op) => {
      if (op === "AddUserMessage" && reason === "no turn id") return Response.json({});
      if (op === "Resume" && reason === "other thread") return { thread: { id: "other" } };
      if (op === "Resume" && reason === "failed resume") return missingThread();
      if (op !== "Attach") return;
      if (++n === 1 || (n === 3 && reason === "empty")) return [];
      return missingThread();
    });
    const stream = reason === "missing again";
    const res = await send("first", { stream });
    const body = await res.text();
    assert.equal(res.status, stream ? 200 : 400);
    if (stream) assert.match(body, /response\.failed/);
    assert.match(body, /"code":"thread_observation_lost"/);
    assert.doesNotMatch(body, /private-thread-id/);
    assert.equal(n, ["empty", "missing again"].includes(reason) ? 3 : 2);
    assert.equal(requests.filter((r) => r.op === "Resume").length, reason === "no turn id" ? 0 : 1);
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
    assert.equal(requests.filter((r) => r.op === "Prewarm").length, 1);
  });
}

test("resumed tool calls require a request ID and a fresh call ID within this turn", async (t) => {
  let n = 0;
  const call = (callId, requestId) => ({
    result: {
      serverRequest: {
        itemToolCall: {
          id: { string: requestId },
          params: { callId, turnId: "turn", tool: "weather", arguments: "{}" },
        },
      },
    },
  });
  const { requests, send } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++n === 1) return calls;
    if (n === 2) return [call("c", "req-c")];
    if (n === 3) return [];
    if (n === 4) return missingThread();
    if (n === 5)
      return [
        call("a", "req-a2"),
        call("c", "req-c2"),
        call("invalid"),
        call("d", "req-d"),
        call("d", "req-d2"),
      ];
  });
  await send("first");
  await send(outputs);
  const res = await send([{ ...outputs[0], call_id: "c" }]);
  const { output } = await res.json();
  assert.deepEqual(
    output.filter((item) => item.type === "function_call").map((item) => item.call_id),
    ["d"],
  );
  assert.equal((await send([{ ...outputs[0], call_id: "d" }])).status, 200);
  assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, 4);
});

test("replayed turnStarted cannot stand in for a missing admission ID", async (t) => {
  let n = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op === "AddUserMessage") return Response.json({});
    if (op !== "Attach") return;
    if (++n === 1) return [notification("turnStarted", { turn: { id: "turn" } })];
    if (n === 2) return missingThread();
  });
  const res = await send("first");
  assert.equal((await res.json()).error?.code, "thread_observation_lost");
  assert.ok(!requests.some((r) => r.op === "Resume"));
});

for (const repeat of [false, true]) {
  test(`stream-embedded missing thread shares one Resume budget, repeated=${repeat}`, async (t) => {
    let n = 0;
    const { requests, send } = fixture(t, (op) => {
      if (op !== "Attach") return;
      if (++n === 1) return [];
      if (n === 2 || repeat)
        return [{ error: { code: 3, message: "unknown thread: private-thread-id" } }];
    });
    const res = await send("first");
    const body = await res.text();
    assert.doesNotMatch(body, /private-thread-id/);
    assert.match(body, repeat ? /thread_observation_lost/ : /answer/);
    assert.equal(n, 3);
    assert.equal(requests.filter((r) => r.op === "Resume").length, 1);
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
  });
}

test("a restored completion marker cannot turn uncorrelated text into a blank success", async (t) => {
  let n = 0;
  const { send } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++n === 1) return [];
    if (n === 2) return missingThread();
    return [notification("itemAgentMessageDelta", { delta: "unattributed" }), complete[1]];
  });
  const res = await send("first");
  assert.equal((await res.json()).error?.code, "thread_observation_lost");
});

test("abort during original-thread resume wins and does not reopen the stream", async (t) => {
  const controller = new AbortController();
  let n = 0;
  const { send } = fixture(t, (op) => {
    if (op === "Attach") return ++n === 1 ? [] : missingThread();
    if (op === "Resume") controller.abort();
  });
  await assert.rejects(send("first", {}, { signal: controller.signal }), { name: "AbortError" });
  assert.equal(n, 2);
});

test("visible output before EOF never starts original-thread recovery", async (t) => {
  const { requests, send } = fixture(t, (op) => (op === "Attach" ? [complete[0]] : undefined));
  const res = await send("first");
  assert.notEqual(res.status, 200);
  assert.deepEqual(
    requests.map((r) => r.op),
    ["Prewarm", "Attach", "AddUserMessage"],
  );
});
