import assert from "node:assert/strict";
import test from "node:test";
import { calls, fixture, notification, outputs } from "./thread-fixture.mjs";

for (const match of [true, false]) {
  test("empty observation after lost third acknowledgement: matching turn=" + match, async (t) => {
    const third = structuredClone(calls[1]);
    third.result.serverRequest.itemToolCall.id.string = "req-c";
    third.result.serverRequest.itemToolCall.params.callId = "c";
    let attaches = 0;
    const replies = [];
    const { send, requests } = fixture(t, (op, request) => {
      if (op === "RespondServerRequest") {
        replies.push(request.requestId);
        if (request.requestId === "req-c") throw new Error("Peer disconnected");
      }
      if (op !== "Attach") return;
      if (++attaches === 1) return [...calls, third];
      if (attaches === 2) return [];
      const turnId = match ? "turn" : "other";
      return [
        notification("itemCompleted", {
          threadId: "t-1",
          turnId,
          item: { agentMessage: { id: "a", phase: "final_answer", text: "verified" } },
        }),
        notification("turnCompleted", {
          threadId: "t-1",
          turn: { id: turnId, status: "TURN_STATUS_COMPLETED" },
        }),
      ];
    });
    await send("first");
    const result = await send([...outputs, { ...outputs[1], call_id: "c" }]);
    assert.equal(result.status, match ? 200 : 409);
    assert.match(await result.text(), match ? /verified/ : /tool_ack_unconfirmed_transport/);
    assert.equal(attaches, 3);
    assert.deepEqual(replies, ["req-a", "req-b", "req-c"]);
    assert.equal(requests.filter((r) => r.op === "AddUserMessage").length, 1);
  });
}
