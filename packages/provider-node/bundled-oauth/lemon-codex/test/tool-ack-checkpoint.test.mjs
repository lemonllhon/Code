import assert from "node:assert/strict";
import test from "node:test";
import { calls, complete, fixture, outputs } from "./thread-fixture.mjs";

function batch(prefix, count) {
  const ids = Array.from({ length: count }, (_, i) => prefix + (i + 1));
  return {
    ids,
    calls: ids.map((callId) => ({
      result: {
        serverRequest: {
          itemToolCall: {
            id: { string: callId },
            params: { callId, turnId: "turn", tool: "weather", arguments: "{}" },
          },
        },
      },
    })),
    outputs: ids.map((call_id) => ({ type: "function_call_output", call_id, output: call_id })),
  };
}

const first = batch("a", 10);
const next = batch("b", 3);

test("a partial batch reconnects in place once, including after parking again", async (t) => {
  const frames = [first.calls, next.calls, complete];
  const written = [];
  const failed = new Map();
  const { send, requests } = fixture(t, (op, request) => {
    if (op === "Attach") return frames.shift();
    if (op !== "RespondServerRequest") return;
    const id = request.requestId;
    if (id === "a4" || id === "b2") {
      if (!failed.has(id)) {
        failed.set(id, request);
        throw new Error(id === "a4" ? "PRE_SEND: timeout: connect" : "connection failed");
      }
      assert.deepEqual(request, failed.get(id));
    }
    written.push(id);
  });
  await send("first");
  assert.equal((await send(first.outputs)).status, 200);
  const end = await send(next.outputs);
  assert.equal(end.status, 200);
  assert.match(await end.text(), /answer/);
  assert.deepEqual(written, [...first.ids, ...next.ids]);
  assert.equal(requests.filter(({ op }) => op === "Attach").length, 3);
  assert.equal(requests.filter(({ op }) => op === "AddUserMessage").length, 1);
});

test("one reconnect per parked batch even across a second continuation", async (t) => {
  let initial = true;
  const failures = new Set(["a4", "a6", "a7"]);
  const written = [];
  const { send } = fixture(t, (op, request) => {
    if (op === "Attach" && initial) {
      initial = false;
      return first.calls;
    }
    if (op !== "RespondServerRequest") return;
    if (failures.delete(request.requestId)) throw new Error("PRE_SEND: timeout: resolve");
    written.push(request.requestId);
  });
  await send("first");
  assert.equal((await send(first.outputs)).status, 502);
  assert.deepEqual(written, first.ids.slice(0, 5));
  assert.equal((await send(first.outputs)).status, 502);
  assert.deepEqual(written, first.ids.slice(0, 6));
  assert.equal((await send(first.outputs)).status, 200);
  assert.deepEqual(written, first.ids);
});

test("while reconnecting a fourth reply the same turn cannot be claimed twice", async (t) => {
  let initial = true;
  let attempts = 0;
  let duplicateStatus;
  const { send, requests } = fixture(t, async (op, request) => {
    if (op === "Attach" && initial) {
      initial = false;
      return first.calls;
    }
    if (op !== "RespondServerRequest" || request.requestId !== "a4") return;
    if (++attempts === 1) throw new Error("PRE_SEND: connection failed");
    if (attempts === 2) duplicateStatus = (await send(first.outputs)).status;
    throw new Error("io: unexpected end of file, private detail");
  });
  await send("first");
  for (let i = 0; i < 2; i++) {
    const failed = await send(first.outputs);
    assert.equal(failed.status, 409);
    const { error } = await failed.json();
    assert.equal(error.code, "tool_ack_unconfirmed_transport");
    assert.match(error.message, /第 4\/10 项/);
    assert.doesNotMatch(error.message, /private detail/);
  }
  assert.equal(duplicateStatus, 409);
  assert.deepEqual(
    requests
      .filter(({ op }) => op === "RespondServerRequest")
      .map(({ request }) => request.requestId),
    ["a1", "a2", "a3", "a4", "a4"],
  );
});

for (const [reason, status] of [
  ["PRE_SEND: network configuration", 400],
  ["PRE_SEND: invalid proxy url", 502],
  ["timeout: send request", 409],
  ["io: connection failed", 409],
]) {
  test("no inline reconnect on " + reason, async (t) => {
    let initial = true;
    const { send, requests } = fixture(t, (op, request) => {
      if (op === "Attach" && initial) {
        initial = false;
        return calls;
      }
      if (op === "RespondServerRequest" && request.requestId === "req-b") throw new Error(reason);
    });
    await send("first");
    assert.equal((await send(outputs)).status, status);
    assert.equal(requests.filter(({ op }) => op === "RespondServerRequest").length, 2);
  });
}
