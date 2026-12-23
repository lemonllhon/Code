import assert from "node:assert/strict";
import test from "node:test";
import { calls, complete, fixture } from "./thread-fixture.mjs";

const old = { requestTurnKey: "old" };
const next = { requestTurnKey: "queued", allowDetachedToolContinuation: true };
const first = { role: "user", content: "run lookups" };
const followUp = { role: "user", content: "summarize the results" };
const ids = Array.from({ length: 8 }, (_, i) => "call-" + i);
const batch = ids.map((call_id) => ({
  type: "function_call",
  call_id,
  name: "weather",
  arguments: "{}",
}));
const results = ids.map((call_id) => ({
  type: "function_call_output",
  call_id,
  output: "result-" + call_id,
}));
const history = [first, ...batch, ...results];
const queued = [...history, followUp];

async function cancelBatch(
  t,
  { position = 1, disconnect = false, context = old, suffix = [], prewarm, replay = false } = {},
) {
  const ctl = new AbortController();
  let attach = 0;
  const frames = ids.map((callId) => {
    const frame = structuredClone(calls[0]);
    const item = frame.result.serverRequest.itemToolCall;
    item.params.callId = callId;
    item.id.string = "req-" + callId;
    return frame;
  });
  const run = fixture(t, (op, request) => {
    if (op === "Attach") {
      if (++attach === 1) return frames;
      if (replay === "later") {
        if (attach === 3) return [calls[0]];
        if (attach === 4) return [...frames, ...complete];
      }
      if (attach === 3 && replay) return [frames[0], ...complete];
    }
    if (op === "Prewarm" && attach > 1) return prewarm;
    if (op === "RespondServerRequest" && request.requestId === "req-" + ids[position - 1]) {
      if (disconnect) throw new Error("connection lost");
      ctl.abort();
      throw ctl.signal.reason;
    }
  });
  const start = await (await run.send([first], {}, context)).json();
  const write = run.send([...history, ...suffix], {}, { ...context, signal: ctl.signal });
  if (disconnect) assert.equal((await write).status, 409);
  else await assert.rejects(write, { name: "AbortError" });
  assert.equal(run.driver.hasActiveToolContinuation(), true);
  return { ...run, responseId: start.id };
}

for (const [position, stream] of [
  [1, true],
  [4, false],
  [8, false],
]) {
  test(
    "queued input after cancelling reply " + position + "/8 cannot replay prior calls",
    async (t) => {
      const { send, requests } = await cancelBatch(t, { position, replay: true });
      const [a, b] = await Promise.all([
        send(queued, { stream }, next),
        send(queued, { stream }, next),
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409]);
      const output = await (a.ok ? a : b).text();
      assert.match(output, /answer/);
      assert.doesNotMatch(output, /call-0/);
      assert.equal((await send(history, {}, old)).status, 409);
      assert.equal((await send(queued, {}, next)).status, 409);
      const prompts = requests.filter(({ op }) => op === "AddUserMessage");
      assert.deepEqual(
        prompts.map(({ request }) => request.threadId),
        ["t-1", "t-2"],
      );
      const text = JSON.stringify(prompts[1].request.input);
      assert.equal(text.split(followUp.content).length, 2);
      for (const item of results) assert.ok(text.includes(item.output));
      const writes = requests.filter(({ op }) => op === "RespondServerRequest");
      assert.deepEqual(
        writes.map(({ request }) => request.requestId),
        ids.slice(0, position).map((id) => "req-" + id),
      );
    },
  );
}

test("handoff requires a different Host turn, full matching output history and fresh user content", async (t) => {
  const { send, requests, responseId } = await cancelBatch(t, { suffix: [followUp] });
  const fresh = [
    ...queued,
    { role: "user", content: [{ type: "input_text", text: "new instruction" }] },
  ];
  const changed = structuredClone(fresh);
  changed[batch.length + 1].output = "edited";
  for (const [input, extra = {}, context = next] of [
    [history],
    [queued],
    [[...history, { role: "developer", content: "overlay" }]],
    [[...history, { role: "user", content: "  " }]],
    [changed],
    [fresh.slice(1)],
    [[first, ...fresh.slice(2)]],
    [fresh, { previous_response_id: responseId }],
    [fresh, { model: "another" }],
    [fresh, {}, { ...next, ...old }],
    [fresh, {}, { allowDetachedToolContinuation: true }],
    [fresh, { allowDetachedToolContinuation: true }, { requestTurnKey: "queued" }],
  ]) {
    assert.equal((await send(input, extra, context)).status, 409);
  }
  assert.equal(requests.filter(({ op }) => op === "AddUserMessage").length, 1);
  assert.equal((await send(fresh, {}, next)).status, 200);
});

test("replayed call IDs remain filtered when the queued turn itself uses tools", async (t) => {
  const { send, requests } = await cancelBatch(t, { replay: "later" });
  const fresh = await (await send(queued, {}, next)).json();
  assert.deepEqual(
    fresh.output.filter((item) => item.type === "function_call").map((item) => item.call_id),
    ["a"],
  );
  const answer = await send(
    [{ type: "function_call_output", call_id: "a", output: "new result" }],
    {},
    next,
  );
  assert.equal(answer.status, 200);
  const text = await answer.text();
  assert.doesNotMatch(text, /call-0/);
  assert.match(text, /answer/);
  const stale = await send(history, {}, old);
  assert.equal((await stale.json()).error.code, "tool_ack_unconfirmed_transport");
  assert.deepEqual(
    requests
      .filter(({ op }) => op === "RespondServerRequest")
      .map(({ request }) => request.requestId),
    ["req-call-0", "req-a"],
  );
});

for (const [reason, tail] of [
  ["reminder", "<system-reminder>\nTurn budget notice: 2\n</system-reminder>"],
  [
    "automatic continuation",
    "Your previous response ended unexpectedly before producing a reply or tool call. Continue directly — no apology, no recap.",
  ],
]) {
  test(reason + " is not a user handoff", async (t) => {
    const { send } = await cancelBatch(t);
    assert.equal((await send([...history, { role: "user", content: tail }], {}, next)).status, 409);
    assert.equal((await send(queued, {}, next)).status, 200);
  });
}

test("matching IDs and results cannot hide a changed tool invocation", async (t) => {
  const { send } = await cancelBatch(t);
  for (const changes of [{ name: "other" }, { arguments: '{"city":"elsewhere"}' }]) {
    const altered = structuredClone(queued);
    Object.assign(altered[1], changes);
    assert.equal((await send(altered, {}, next)).status, 409);
  }
  assert.equal((await send(queued, {}, next)).status, 200);
});

test("a transport drop or an unattributed cancellation keeps the full guard", async (t) => {
  for (const options of [{ disconnect: true }, { context: {} }]) {
    const { send, requests } = await cancelBatch(t, options);
    const response = await send(queued, {}, next);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "tool_ack_unconfirmed_transport");
    assert.equal(requests.filter(({ op }) => op === "AddUserMessage").length, 1);
  }
});

test("local schema rejection does not consume a queued input", async (t) => {
  const { send, requests } = await cancelBatch(t);
  const invalid = await send(
    queued,
    { text: { format: { type: "json_schema", schema: 1 } } },
    next,
  );
  assert.equal(invalid.status, 400);
  assert.equal(requests.filter(({ op }) => op === "Prewarm").length, 1);
  assert.equal((await send(queued, {}, next)).status, 200);
});

test("a prewarm that returns the cancelled thread cannot receive the new input", async (t) => {
  const { send, requests } = await cancelBatch(t, {
    prewarm: Response.json({ thread: { id: "t-1" } }),
  });
  assert.equal((await send(queued, {}, next)).status, 409);
  assert.equal(requests.filter(({ op }) => op === "AddUserMessage").length, 1);
});
