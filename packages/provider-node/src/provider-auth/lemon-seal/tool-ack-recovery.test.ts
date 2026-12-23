import assert from "node:assert/strict";
import test from "node:test";
import { createLemonSealedAuthDriver } from "./index.js";
import { createSealedFixture, createTestContext } from "./lemon-seal.test.js";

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
        return ids.map((callId, index) => ({
          result: {
            serverRequest: {
              itemToolCall: {
                id: { string: `req-${index}` },
                params: { threadId, turnId, callId, tool: "lookup", arguments: "{}" },
              },
            },
          },
        }));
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
      input: ids.map((call_id) => ({ type: "function_call_output", call_id, output: "ok" })),
    };
    const result = await send(continuation);
    if (confirmed) {
      assert.equal(result.status, 200);
      const sse = await result.text();
      assert.equal(sse.match(/"delta":"batch-done"/gu)?.length, 1);
      assert.match(sse, /"type":"response\.completed"/u);
      assert.doesNotMatch(sse, /response\.failed|tool_ack_unconfirmed|not-final/u);
    } else {
      for (const rejected of [result, await send(continuation)]) {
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
