import assert from "node:assert/strict";
import test from "node:test";
import { calls, outputs, complete, notification, fixture } from "./thread-fixture.mjs";

const threadId = "t-1";
const turnId = "turn";
const final = (params = {}, phase = "final_answer") =>
  notification("itemCompleted", {
    threadId,
    turnId,
    item: { agentMessage: { id: "answer-id", text: "verified answer", phase } },
    ...params,
  });
const done = (params = {}) =>
  notification("turnCompleted", {
    threadId,
    turn: { id: turnId, status: "TURN_STATUS_COMPLETED" },
    ...params,
  });
const usage = (params = {}) =>
  notification("threadTokenUsageUpdated", {
    threadId,
    tokenUsage: { last: { inputTokens: 1 } },
    ...params,
  });
const progress = final({
  item: { agentMessage: { id: "progress-id", text: "progress only", phase: "commentary" } },
});

function interrupted(t, frames, failAt = 2, error = new Error("io: unexpected end of file")) {
  let attach = 0;
  let replies = 0;
  return fixture(t, (op) => {
    if (op === "Attach") return ++attach === 1 ? calls : frames;
    if (op !== "RespondServerRequest" || ++replies !== failAt) return;
    if (error instanceof Response) return error;
    throw error;
  });
}

for (const stream of [false, true]) {
  test(
    "skip only attributable Attach progress before verifying the answer, stream=" + stream,
    async (t) => {
      const { send, requests, driver } = interrupted(t, [
        notification("turnStarted", {
          threadId,
          turn: { id: turnId, status: "TURN_STATUS_IN_PROGRESS" },
        }),
        usage(),
        complete[0],
        progress,
        notification("itemStarted", {
          threadId,
          turnId,
          item: { agentMessage: { id: "answer-id" } },
        }),
        notification("itemAgentMessageDelta", { threadId, turnId, delta: "partial" }),
        final(),
        usage({ turnId }),
        done(),
      ]);
      await send("first");
      const res = await send(outputs, { stream });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.match(text, /verified answer/);
      assert.doesNotMatch(text, /progress only|partial|unconfirmed/);
      assert.equal(driver.hasActiveToolContinuation(), false);
      assert.deepEqual(
        requests.map(({ op, request }) => (op === "RespondServerRequest" ? request.requestId : op)),
        ["Prewarm", "Attach", "AddUserMessage", "Attach", "req-a", "req-b"],
      );
    },
  );

  test(
    "recover only the original completed answer on lost last reply, stream=" + stream,
    async (t) => {
      const { send, driver, requests } = interrupted(t, [
        notification("itemAgentMessageDelta", { threadId, turnId, delta: "partial" }),
        final(),
        done(),
      ]);
      await send("first");
      const result = await send(outputs, { stream });
      assert.equal(result.status, 200);
      const text = await result.text();
      assert.match(text, /verified answer/);
      assert.doesNotMatch(text, /partial|unconfirmed/);
      if (stream) assert.match(text, /response\.completed/);
      assert.equal(driver.hasActiveToolContinuation(), false);
      assert.deepEqual(
        requests.map(({ op }) => op),
        [
          "Prewarm",
          "Attach",
          "AddUserMessage",
          "Attach",
          "RespondServerRequest",
          "RespondServerRequest",
        ],
      );
      assert.deepEqual(
        requests.slice(-2).map((r) => r.request.requestId),
        ["req-a", "req-b"],
      );
    },
  );
}

for (const [reason, frames, failAt] of [
  ["still unsent results", [final(), done()], 1],
  ["incomplete", [final()]],
  ["bare deltas", complete],
  ["unattributed answer", [final({ threadId: undefined }), done()]],
  ["another turn", [final({ turnId: "older" }), done()]],
  ["another thread", [final(), done({ threadId: "older" })]],
  ["commentary", [final({}, "commentary"), done()]],
  ["progress after answer", [final(), progress, done()]],
  [
    "delta after answer",
    [final(), notification("itemAgentMessageDelta", { threadId, turnId, delta: "other" }), done()],
  ],
  ["threadless usage", [usage({ threadId: undefined, turnId }), final(), done()]],
  ["other usage thread", [usage({ threadId: "foreign" }), final(), done()]],
  ["other usage turn", [usage({ turnId: "foreign" }), final(), done()]],
  ["conflicting usage turn", [usage({ turnId, turn: { id: "old" } }), final(), done()]],
  ["usage error", [usage({ turnId, error: { message: "private" } }), final(), done()]],
  [
    "failed turn on usage",
    [usage({ turn: { id: turnId, status: "TURN_STATUS_FAILED" } }), final(), done()],
  ],
  [
    "interrupted turn",
    [
      notification("turnStarted", {
        threadId,
        turn: { id: turnId, status: "TURN_STATUS_INTERRUPTED" },
      }),
      final(),
      done(),
    ],
  ],
  [
    "delta from another thread",
    [
      notification("itemAgentMessageDelta", { threadId: "other", turnId, delta: "other" }),
      final(),
      done(),
    ],
  ],
  [
    "unattributed delta",
    [notification("itemAgentMessageDelta", { delta: "other" }), final(), done()],
  ],
  ["invalid usage", [usage({ turnId, tokenUsage: [] }), final(), done()]],
  ["usage limit", [...Array(255).fill(usage()), final(), done()]],
  ["new tool before answer", [calls[0], final(), done()]],
  ...["itemStarted", "itemCompleted"].map((type) => [
    "tool " + type,
    [
      notification(type, { threadId, turnId, item: { dynamicToolCall: { id: "unseen" } } }),
      final(),
      done(),
    ],
  ]),
  ["unknown event", [notification("unexpected", { threadId, turnId }), final(), done()]],
  [
    "mixed events",
    [
      {
        result: {
          notification: { ...usage().result.notification, ...final().result.notification },
        },
      },
      done(),
    ],
  ],
  [
    "malformed id",
    [
      final({ item: { agentMessage: { id: {}, text: "untrusted", phase: "final_answer" } } }),
      done(),
    ],
  ],
  [
    "mixed item",
    [
      final({
        item: {
          agentMessage: { id: "x", text: "untrusted", phase: "final_answer" },
          dynamicToolCall: {},
        },
      }),
      done(),
    ],
  ],
  ["over budget", [final({ padding: "x".repeat(1024 * 1024) }), done()]],
  ["ambiguous", [final(), final(), done()]],
  ["new tool", [final(), calls[1], done()]],
  ["no explicit success", [final(), done({ turn: { id: turnId } })]],
  ["conflicting completion", [final(), done({ turnId: "older" })]],
  ["failed", [final(), done({ turn: { id: turnId, status: "TURN_STATUS_FAILED" } })]],
  ["error envelope", [final(), { error: { message: "private" } }, done()]],
]) {
  test("uncertain tool reply stays protected for " + reason, async (t) => {
    const { send, requests } = interrupted(t, frames, failAt);
    await send("first");
    for (let i = 0; i < 2; i++) {
      const res = await send(outputs);
      assert.equal(res.status, 409);
      const { error } = await res.json();
      assert.equal(error.code, "tool_ack_unconfirmed_transport");
      assert.ok(error.message.includes("本批第 " + (failAt ?? 2) + "/2 项"));
      assert.doesNotMatch(error.message, /verified answer|private/);
    }
    assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, failAt ?? 2);
    assert.equal(requests.filter((r) => r.op === "Attach").length, 2);
  });
}

test("post-write connection codes cannot unlock another reply", async (t) => {
  const { send, requests } = interrupted(
    t,
    [],
    1,
    new Error("io: read ECONNREFUSED after sending body"),
  );
  await send("first");
  assert.equal((await send(outputs)).status, 409);
  assert.equal((await send(outputs)).status, 409);
  assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, 1);
});

test("cancelling after dispatch cannot clear the guard or send the remaining outputs", async (t) => {
  const ctl = new AbortController();
  let attach = 0;
  const { send, requests, driver } = fixture(t, (op) => {
    if (op === "Attach" && !attach++) return calls;
    if (op === "RespondServerRequest") {
      ctl.abort();
      throw ctl.signal.reason;
    }
  });
  await send("first");
  await assert.rejects(send(outputs, {}, { signal: ctl.signal }), { name: "AbortError" });
  assert.equal(driver.hasActiveToolContinuation(), true);
  const conflict = await send(outputs);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "tool_ack_unconfirmed_transport");
  assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, 1);
});

for (const abort of [false, true]) {
  test(
    "pending observation remains exclusive until " +
      (abort ? "user cancellation" : "the read budget"),
    async (t) => {
      t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1000 });
      const started = Promise.withResolvers();
      const cancelled = Promise.withResolvers();
      const ctl = new AbortController();
      const pending = new Response(
        new ReadableStream(
          {
            pull() {
              started.resolve();
            },
            cancel() {
              cancelled.resolve();
            },
          },
          { highWaterMark: 0 },
        ),
        { headers: { "content-type": "application/x-ndjson" } },
      );
      const { send, requests, driver } = interrupted(t, pending);
      await send("first");
      const result = send(outputs, {}, { signal: ctl.signal });
      await started.promise;
      assert.equal((await send(outputs)).status, 409);
      if (abort) {
        ctl.abort();
        await assert.rejects(result, { name: "AbortError" });
        assert.equal(driver.hasActiveToolContinuation(), true);
        const history = [
          { role: "user", content: "first" },
          ...outputs.map(({ call_id }) => ({
            type: "function_call",
            name: "weather",
            arguments: "{}",
            call_id,
          })),
          ...outputs,
        ];
        assert.equal(
          (await send(history, {}, { allowDetachedToolContinuation: true })).status,
          409,
        );
        assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
        t.mock.timers.tick(30001);
      } else {
        t.mock.timers.tick(5000);
        const failed = await result;
        assert.equal(failed.status, 409);
        assert.match((await failed.json()).error.message, /等待 25 秒/);
        t.mock.timers.tick(24999);
        assert.equal(driver.hasActiveToolContinuation(), true);
        t.mock.timers.tick(2);
      }
      await cancelled.promise;
      assert.equal(driver.hasActiveToolContinuation(), false);
      assert.equal(requests.filter((r) => r.op === "RespondServerRequest").length, 2);
    },
  );
}

test("network configuration failed before dispatch and can be corrected without a new turn", async (t) => {
  const { send, requests } = interrupted(
    t,
    complete,
    2,
    new Error("PRE_SEND: network configuration"),
  );
  await send("first");
  const blocked = await send(outputs);
  assert.equal(blocked.status, 400);
  assert.equal((await blocked.json()).error.code, "network_configuration_error");
  assert.equal((await send(outputs)).status, 200);
  assert.deepEqual(
    requests.filter((r) => r.op === "RespondServerRequest").map((r) => r.request.requestId),
    ["req-a", "req-b", "req-b"],
  );
});

test("Attach configuration failure is terminal and never exposes a native error", async (t) => {
  const { send, requests } = fixture(t, (op) => {
    if (op === "Attach") throw new Error("PRE_SEND: network configuration");
  });
  const res = await send("first");
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, "network_configuration_error");
  assert.equal(requests.filter((r) => r.op === "Attach").length, 1);
});

test("a replayed turn start cannot prove ownership of an untagged tool", async (t) => {
  let attach = 0;
  const untagged = structuredClone(calls[0]);
  delete untagged.result.serverRequest.itemToolCall.params.turnId;
  const { send } = fixture(t, (op) => {
    if (op === "AddUserMessage") return Response.json({});
    if (op === "Attach")
      return ++attach === 1
        ? [notification("turnStarted", { threadId, turn: { id: turnId } }), untagged]
        : [final(), done()];
    if (op === "RespondServerRequest") throw new Error("io: unexpected end of file");
  });
  await send("first");
  assert.equal((await send(outputs.slice(0, 1))).status, 409);
});

test("normal continuation filters replays with changed request IDs and duplicate calls", async (t) => {
  let attach = 0;
  const call = (id, callId) => ({
    result: {
      serverRequest: {
        itemToolCall: {
          id: { string: id },
          params: { turnId, threadId, callId, tool: "weather", arguments: "{}" },
        },
      },
    },
  });
  const { send, requests } = fixture(t, (op) => {
    if (op !== "Attach") return;
    if (++attach === 1) return calls;
    if (attach === 2) {
      const foreign = call("c", "foreign");
      foreign.result.serverRequest.itemToolCall.params.threadId = "another";
      return [
        call("another-a", "a"),
        call(undefined, "invalid"),
        foreign,
        call("c", "c"),
        call("another-c", "c"),
      ];
    }
  });
  await send("first");
  const body = await (await send(outputs)).json();
  assert.deepEqual(
    body.output.filter((x) => x.type === "function_call").map((x) => x.call_id),
    ["c"],
  );
  assert.equal((await send([{ ...outputs[0], call_id: "c" }])).status, 200);
  assert.deepEqual(
    requests.filter((r) => r.op === "RespondServerRequest").map((r) => r.request.requestId),
    ["req-a", "req-b", "c"],
  );
});
