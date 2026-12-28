import assert from "node:assert/strict";
import test from "node:test";
import { createLemonSealedAuthDriver } from "./index.js";
import { createSealedFixture, createTestContext } from "./lemon-seal.test.js";

function lookupCalls(ids: string[], threadId: unknown) {
  return ids.map((callId, index) => ({
    result: {
      serverRequest: {
        itemToolCall: {
          id: { string: `req-${index}` },
          params: { threadId, turnId: "turn-1", callId, tool: "lookup", arguments: "{}" },
        },
      },
    },
  }));
}

async function startLookups(
  driver: Awaited<ReturnType<typeof createLemonSealedAuthDriver>>,
  ids: string[],
) {
  const ctx = createTestContext();
  const send = (payload: Record<string, unknown>) =>
    driver.fetch(
      new Request("https://lemon.lcode.invalid/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.2-sol", stream: true, ...payload }),
      }),
      ctx,
    );
  const first = await send({
    tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
    input: "run lookups",
  });
  assert.equal(first.status, 200);
  const start = await first.text();
  const responseId = /"response":\{"id":"(resp_[^"]+)"/u.exec(start)?.[1];
  assert.ok(responseId);
  for (const id of ids) assert.ok(start.includes(`"call_id":"${id}"`));
  const continuation = {
    previous_response_id: responseId,
    input: ids.map((call_id) => ({
      type: "function_call_output",
      call_id,
      output: `ok-${call_id}`,
    })),
  };
  return () => send(continuation);
}

test("sealed driver continues after a missing first request only with the complete batch", async (t) => {
  let initial = true;
  const { oauth, mockFetch, rpcCalls } = createSealedFixture((op, request) => {
    if (op === "Attach" && initial) {
      initial = false;
      return lookupCalls(["lookup-a"], request.threadId);
    }
    if (op === "RespondServerRequest")
      return Response.json(
        { message: "unknown thread service server request id: req-0" },
        { status: 400 },
      );
    return undefined;
  });
  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  t.after(() => driver.dispose?.());
  const resume = await startLookups(driver, ["lookup-a"]);
  const partial = await resume();
  assert.equal(partial.status, 400);
  assert.match(await partial.text(), /thread_observation_lost/u);
  const recovered = await driver.fetch(
    new Request("https://lemon.lcode.invalid/v1/responses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-6.2-sol",
        tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
        input: [
          { role: "user", content: "run lookups" },
          { type: "function_call", name: "lookup", arguments: "{}", call_id: "lookup-a" },
          { type: "function_call_output", call_id: "lookup-a", output: "ok-lookup-a" },
        ],
      }),
    }),
    createTestContext(),
  );
  assert.equal(recovered.status, 200);
  assert.match(await recovered.text(), /sealed-hello/u);
  assert.equal(rpcCalls.filter((c) => c.op === "RespondServerRequest").length, 1);
  const messages = rpcCalls.filter((c) => c.op === "AddUserMessage");
  assert.equal(messages.length, 2);
  assert.notEqual(messages[0]?.request.threadId, messages[1]?.request.threadId);
  assert.match(JSON.stringify(messages[1]?.request.input), /ok-lookup-a/u);
});

for (const scenario of ["connect", "disconnect", "connect then disconnect"] as const) {
  test(`sealed tool reply at 4/10: ${scenario}`, { timeout: 30_000 }, async (t) => {
    const ids = Array.from({ length: 10 }, (_, i) => `call_${i}`);
    const requestIds = ids.map((_, i) => `req-${i}`);
    const writes: unknown[] = [];
    let initial = true;
    let failConnect = scenario !== "disconnect";
    const { oauth, mockFetch, rpcCalls } = createSealedFixture((op, request) => {
      if (op === "Attach" && initial) {
        initial = false;
        return lookupCalls(ids, request.threadId);
      }
      if (op !== "RespondServerRequest") return;
      // 夹具记录了所有派发尝试，建连失败时没有写出。写后断线则必须拦住第 4 项及整批重发。
      if (request.requestId === "req-3" && failConnect) {
        failConnect = false;
        throw new Error("PRE_SEND: timeout: connect");
      }
      writes.push(request.requestId);
      if (request.requestId === "req-3" && scenario !== "connect") {
        throw new Error("io: unexpected end of file");
      }
    });
    const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
    t.after(() => driver.dispose?.());
    const resume = await startLookups(driver, ids);
    const result = await resume();
    if (scenario === "connect") {
      assert.equal(result.status, 200);
      assert.match(await result.text(), /sealed-hello/u);
      assert.deepEqual(writes, requestIds);
    } else {
      for (const rejected of [result, await resume()]) {
        assert.equal(rejected.status, 409);
        const error = await rejected.text();
        assert.match(error, /tool_ack_unconfirmed_transport/u);
        assert.match(error, /本批第 4\/10 项/u);
        assert.doesNotMatch(error, /sealed-hello|unexpected end of file|PRE_SEND/u);
      }
      assert.deepEqual(writes, requestIds.slice(0, 4));
    }
    const attempts = rpcCalls.filter(({ op }) => op === "RespondServerRequest");
    if (scenario !== "disconnect") assert.deepEqual(attempts[3]?.request, attempts[4]?.request);
    assert.deepEqual(
      rpcCalls.map(({ op, request }) => (op === "RespondServerRequest" ? request.requestId : op)),
      [
        "Prewarm",
        "Attach",
        "AddUserMessage",
        "Attach",
        ...requestIds.slice(0, 3),
        ...(scenario === "disconnect" ? [] : ["req-3"]),
        ...writes.slice(3),
      ],
    );
  });
}

test(
  "sealed cancellation at 1/8 admits a queued user turn without replaying the batch",
  { timeout: 30_000 },
  async (t) => {
    const ids = Array.from({ length: 8 }, (_, i) => `call_${i}`);
    const controller = new AbortController();
    const interrupted = Promise.withResolvers<void>();
    let initial = true;
    const { oauth, mockFetch, rpcCalls } = createSealedFixture(async (op, request, init) => {
      if (op === "Attach" && initial) {
        initial = false;
        return lookupCalls(ids, request.threadId);
      }
      if (
        op === "RespondServerRequest" &&
        request.requestId === "req-0" &&
        !controller.signal.aborted
      ) {
        // 仅在真实写入到达夹具后取消，等待密封进程将取消传回，避免用延时猜测交接顺序。
        const signal = init.signal!;
        const stopped = Promise.withResolvers<void>();
        signal.addEventListener("abort", () => stopped.resolve(), { once: true });
        controller.abort();
        await stopped.promise;
        signal.throwIfAborted();
      }
      if (op === "InterruptTurn") interrupted.resolve();
    });
    const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
    t.after(() => driver.dispose?.());
    const send = (input: unknown[], turn: string, signal?: AbortSignal) =>
      driver.fetch(
        new Request("https://lemon.lcode.invalid/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "gpt-6.2-sol",
            stream: true,
            tools: [{ type: "function", name: "lookup", parameters: { type: "object" } }],
            input,
          }),
        }),
        createTestContext({
          requestTurnKey: turn,
          allowDetachedToolContinuation: turn === "new",
          signal,
        }),
      );
    const user = { role: "user", content: "run lookups" };
    const start = await (await send([user], "old")).text();
    for (const id of ids) assert.ok(start.includes(`"call_id":"${id}"`));
    const history = [
      user,
      ...ids.map((call_id) => ({
        type: "function_call",
        call_id,
        name: "lookup",
        arguments: "{}",
      })),
      ...ids.map((call_id) => ({
        type: "function_call_output",
        call_id,
        output: `result-${call_id}`,
      })),
    ];
    await assert.rejects(send(history, "old", controller.signal), { name: "AbortError" });
    await interrupted.promise;
    const queued = await send(
      [...history, { role: "user", content: "summarize these results" }],
      "new",
    );
    assert.equal(queued.status, 200);
    assert.match(await queued.text(), /sealed-hello/u);
    const replay = await send(history, "old");
    assert.equal(replay.status, 409);
    assert.match(await replay.text(), /tool_ack_unconfirmed_transport/u);
    const writes = rpcCalls.filter((call) => call.op === "RespondServerRequest");
    assert.deepEqual(
      writes.map((call) => call.request.requestId),
      ["req-0"],
    );
    const prompts = rpcCalls.filter((call) => call.op === "AddUserMessage");
    assert.equal(prompts.length, 2);
    assert.notEqual(prompts[0]!.request.threadId, prompts[1]!.request.threadId);
    const submitted = JSON.stringify(prompts[1]!.request.input);
    for (const id of ids) assert.ok(submitted.includes(`result-${id}`));
    assert.equal(submitted.match(/summarize these results/gu)?.length, 1);
  },
);

for (const [size, confirmed] of [
  [1, true],
  [3, true],
  [8, true],
  [6, false],
] as const) {
  test(`sealed tool batch of ${size} after lost final ack ${confirmed ? "delivers verified SSE" : "rejects an unrelated completion"}`, async (t) => {
    const ids = Array.from({ length: size }, (_, i) => `call_${i}`);
    const turnId = "turn-1";
    let initial = true;
    let finishAttach: (() => void) | undefined;
    const { oauth, mockFetch, rpcCalls } = createSealedFixture((op, request) => {
      if (op === "RespondServerRequest" && request.requestId === `req-${size - 1}`) {
        finishAttach?.();
        throw new Error("io: unexpected end of file");
      }
      if (op !== "Attach") return;
      const threadId = request.threadId;
      if (initial) {
        initial = false;
        return lookupCalls(ids, threadId);
      }

      // 最后一条写入到达后，已打开的原流才交付终稿。错误线程的完成帧不能解除保护。
      const frames = [
        {
          threadTokenUsageUpdated: {
            params: { threadId, tokenUsage: { last: { inputTokens: 9 } } },
          },
        },
        {
          itemCompleted: {
            params: {
              threadId,
              turnId,
              item: { agentMessage: { id: "progress", phase: "commentary", text: "not-final" } },
            },
          },
        },
        {
          itemCompleted: {
            params: {
              threadId,
              turnId,
              item: { agentMessage: { id: "msg-1", phase: "final_answer", text: "batch-done" } },
            },
          },
        },
        {
          turnCompleted: {
            params: {
              threadId: confirmed ? threadId : "other-thread",
              turn: { id: turnId, status: "TURN_STATUS_COMPLETED" },
            },
          },
        },
      ];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          finishAttach = () => {
            for (const notification of frames) {
              controller.enqueue(Buffer.from(JSON.stringify({ result: { notification } }) + "\n"));
            }
            controller.close();
          };
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    });
    const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
    t.after(() => driver.dispose?.());
    const resume = await startLookups(driver, ids);
    const result = await resume();
    if (confirmed) {
      assert.equal(result.status, 200);
      const sse = await result.text();
      assert.equal(sse.match(/"delta":"batch-done"/gu)?.length, 1);
      assert.match(sse, /"type":"response\.completed"/u);
      assert.doesNotMatch(sse, /response\.failed|tool_ack_unconfirmed|not-final/u);
    } else {
      for (const rejected of [result, await resume()]) {
        assert.equal(rejected.status, 409);
        const error = await rejected.text();
        assert.match(error, /tool_ack_unconfirmed_transport/u);
        assert.doesNotMatch(error, /batch-done|other-thread/u);
      }
    }
    assert.equal(driver.hasActiveToolContinuation?.(), !confirmed);
    assert.deepEqual(
      rpcCalls.map(({ op, request }) => (op === "RespondServerRequest" ? request.requestId : op)),
      ["Prewarm", "Attach", "AddUserMessage", "Attach", ...ids.map((_, i) => `req-${i}`)],
    );
  });
}
