import assert from "node:assert/strict";
import test from "node:test";
import { calls, complete, fixture, history, notification, outputs } from "./thread-fixture.mjs";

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
const missing = "unknown thread service server request id";
const reject = (message) => Response.json({ message }, { status: 400 });

for (const stream of [false, true]) {
  test(`missing first request continues on a fresh thread with all results, stream=${stream}`, async (t) => {
    let initial = true;
    const { driver, requests, send } = fixture(t, (op, request) => {
      if (op === "Attach" && initial) {
        initial = false;
        return calls;
      }
      if (op === "RespondServerRequest")
        return stream
          ? Response.json({ code: 3, message: missing })
          : reject(`Client specified an invalid argument: ${missing}: ${request.requestId}`);
      if (op === "Attach" && request.threadId === "t-2") return [...calls, ...complete];
    });
    await send("first");
    requests.length = 0;
    const res = await send(full, { stream });
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.match(text, /answer/);
    assert.doesNotMatch(text, /"function_call"|unknown thread/);
    assert.deepEqual(
      requests.map((r) => r.op),
      ["Attach", "RespondServerRequest", "Prewarm", "Attach", "AddUserMessage"],
    );
    const added = requests.at(-1).request;
    assert.equal(added.threadId, "t-2");
    assert.match(JSON.stringify(added.input), /first.*sun.*sun/);
    assert.equal(driver.hasActiveToolContinuation(), false);
  });
}

for (const partial of [false, true]) {
  test(`unknown request cannot be resent after partial success or without history, partial=${partial}`, async (t) => {
    let initial = true;
    const { requests, send } = fixture(t, (op, request) => {
      if (op === "Attach" && initial) {
        initial = false;
        return calls;
      }
      if (op === "RespondServerRequest" && request.requestId === (partial ? "req-b" : "req-a"))
        return reject(missing);
    });
    await send("first");
    for (let i = 0; i < 2; i++) {
      const res = await send(partial ? full : outputs, i && partial ? { tool_choice: "none" } : {});
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error.code, "thread_observation_lost");
    }
    assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, partial ? 2 : 1);
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
  });
}

test("only one continuation owns the handoff through the new thread's admission", async (t) => {
  let initial = true;
  let concurrent;
  const { requests, send } = fixture(t, async (op, request) => {
    if (op === "Attach" && initial) {
      initial = false;
      return calls;
    }
    if (op === "RespondServerRequest") return reject(missing);
    if (op === "AddUserMessage" && request.threadId === "t-2")
      concurrent = await send(full, {}, { allowDetachedToolContinuation: true });
  });
  await send("first");
  assert.equal((await send(full)).status, 200);
  assert.equal(concurrent.status, 409);
  assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 2);
});

for (const [status, body] of [
  [400, { requestId: "other", error: { message: missing } }],
  [400, { code: 9, error: { message: missing } }],
  [404, { message: missing + ": other" }],
  [410, { message: missing + ": other" }],
]) {
  test(`conflicting request identity or code cannot authorize a new turn: ${status} ${JSON.stringify(body)}`, async (t) => {
    let initial = true;
    const { requests, send } = fixture(t, (op) => {
      if (op === "Attach" && initial) {
        initial = false;
        return calls;
      }
      if (op === "RespondServerRequest") return Response.json(body, { status });
    });
    await send("first");
    assert.equal((await send(full)).status, status);
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
  });
}

for (const message of [
  "unknown thread",
  "invalid argument",
  missing + ": other",
  "quoted " + missing,
]) {
  test(`other 400 cannot authorize replacing a parked thread: ${message}`, async (t) => {
    let initial = true;
    const { requests, send } = fixture(t, (op) => {
      if (op === "Attach" && initial) {
        initial = false;
        return calls;
      }
      if (op === "RespondServerRequest") return reject(message);
    });
    await send("first");
    const res = await send(full);
    assert.equal(res.status, 400);
    assert.notEqual((await res.json()).error.code, "thread_observation_lost");
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
  });
}

test("first reply shares the one pre-send reconnect with remaining replies", async (t) => {
  let initial = true;
  const failures = new Set(["req-a", "req-b"]);
  const { requests, send } = fixture(t, (op, request) => {
    if (op === "Attach" && initial) {
      initial = false;
      return calls;
    }
    if (op === "RespondServerRequest" && failures.delete(request.requestId))
      throw new Error("PRE_SEND: timeout: connect");
  });
  await send("first");
  assert.equal((await send(outputs)).status, 502);
  assert.equal(failures.size, 0);
  assert.equal((await send(outputs)).status, 200);
  assert.deepEqual(
    requests.filter((r) => r.op === "RespondServerRequest").map((r) => r.request.requestId),
    ["req-a", "req-a", "req-b", "req-b"],
  );
});

test("an unknown request is not a missing thread on Attach", async (t) => {
  const { send, requests } = fixture(t, (op) => {
    if (op === "Attach") return reject(missing);
  });
  const res = await send("first");
  assert.equal(res.status, 400);
  assert.deepEqual(
    requests.map((r) => r.op),
    ["Prewarm", "Attach"],
  );
});

const summary = notification("itemReasoningSummaryTextDelta", {
  turnId: "turn",
  delta: "progress",
});
for (const missing of [false, true]) {
  test(`tool continuation observes summary then EOF or missing thread without replay, missing=${missing}`, async (t) => {
    let n = 0;
    const { requests, send } = fixture(t, (op) => {
      if (op !== "Attach") return;
      if (++n === 1) return calls;
      if (n === 2)
        return missing ? [summary, { error: { code: 3, message: "unknown thread" } }] : [summary];
      return [summary, ...complete];
    });
    await send("first");
    const body = await (await send(outputs, { stream: true })).text();
    assert.match(body, /response\.completed/);
    assert.match(body, /answer/);
    assert.equal((body.match(/"delta":"progress"/g) ?? []).length, 1);
    assert.deepEqual(
      requests.map((r) => r.op),
      [
        "Prewarm",
        "Attach",
        "AddUserMessage",
        "Attach",
        "RespondServerRequest",
        "RespondServerRequest",
        ...(missing ? ["Resume"] : []),
        "Attach",
      ],
    );
  });
}

function interrupted() {
  let started = false;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (started) return controller.error(new Error("timeout: per read"));
        started = true;
        controller.enqueue(new TextEncoder().encode(JSON.stringify(summary) + "\n"));
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );
}

for (const status of [
  "TURN_STATUS_INTERRUPTED",
  "TURN_STATUS_CANCELLED",
  "TURN_STATUS_IN_PROGRESS",
  undefined,
]) {
  for (const stream of [true, false]) {
    test(`after a summary ${status} cannot report success, stream=${stream}`, async (t) => {
      let n = 0;
      const { send } = fixture(t, (op) => {
        if (op !== "Attach") return;
        if (++n === 1) return interrupted();
        return [complete[0], notification("turnCompleted", { turn: { id: "turn", status } })];
      });
      const body = await (await send("first", { stream })).text();
      assert.match(body, /thread_observation_lost/);
      assert.doesNotMatch(body, /response\.completed/);
    });
  }
}

for (const finish of [true, false]) {
  test(`summary-only read failure observes the admitted turn without repeating it, finish=${finish}`, async (t) => {
    let n = 0;
    const { requests, send } = fixture(t, (op) => {
      if (op !== "Attach") return;
      if (++n === 1) return interrupted();
      return [
        summary,
        notification("itemAgentMessageDelta", { turnId: "old", delta: "stale" }),
        notification("itemAgentMessageDelta", { delta: "unattributed" }),
        ...(finish ? complete : [complete[1]]),
      ];
    });
    const body = await (await send("first", { stream: true })).text();
    assert.match(body, finish ? /answer/ : /thread_observation_lost/);
    assert.equal((body.match(/"delta":"progress"/g) ?? []).length, 1);
    assert.doesNotMatch(body, /stale|unattributed|progressprogress/);
    assert.deepEqual(
      requests.map((r) => r.op),
      ["Prewarm", "Attach", "AddUserMessage", "Attach"],
    );
  });
}

for (const [label, frames] of [
  ["completed calls", [...calls, complete[1]]],
  [
    "progress",
    [
      notification("itemCompleted", {
        turnId: "turn",
        item: { agentMessage: { id: "note", phase: "commentary", text: "progress only" } },
      }),
      complete[1],
    ],
  ],
  [
    "progress with delta",
    [
      notification("itemAgentMessageDelta", {
        turnId: "turn",
        itemId: "note",
        delta: "progress only",
      }),
      notification("itemCompleted", {
        turnId: "turn",
        item: { agentMessage: { id: "note", phase: "commentary", text: "progress only" } },
      }),
      complete[1],
    ],
  ],
  [
    "approval",
    [
      {
        result: {
          serverRequest: {
            approval: { id: { string: "req-1" }, params: { turnId: "turn" } },
          },
        },
      },
      ...complete,
    ],
  ],
]) {
  test(`read-only observation rejects ${label} without emitting calls or writing replies`, async (t) => {
    let n = 0;
    const { requests, send } = fixture(t, (op) => {
      if (op === "Attach") return ++n === 1 ? interrupted() : frames;
    });
    const body = await (await send("first", { stream: true })).text();
    assert.match(body, /thread_observation_lost/);
    assert.doesNotMatch(body, /progress only|function_call|response\.completed/);
    assert.deepEqual(
      requests.map((r) => r.op),
      ["Prewarm", "Attach", "AddUserMessage", "Attach"],
    );
  });
}

test("a recovered live batch is registered before delivery and accepts results once", async (t) => {
  let n = 0;
  const { driver, requests, send } = fixture(t, (op) => {
    if (op === "Attach") return [interrupted, () => calls, () => complete][n++]();
  });
  const body = await (await send("first", { stream: true })).text();
  assert.match(body, /function_call/);
  assert.equal(driver.hasActiveToolContinuation(), true);
  assert.equal((await send(outputs)).status, 200);
  assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, 2);
  assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
});

test("an aborted reattach after summary cannot trigger another inference", async (t) => {
  const controller = new AbortController();
  let n = 0;
  const { requests, send } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++n === 1) return interrupted();
    controller.abort();
    throw controller.signal.reason;
  });
  await assert.rejects(send("first", {}, { signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(
    requests.map((r) => r.op),
    ["Prewarm", "Attach", "AddUserMessage", "Attach", "InterruptTurn"],
  );
});
