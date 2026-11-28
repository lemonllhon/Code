import assert from "node:assert/strict";
import test from "node:test";
import { prepareResponses } from "./openai-request.js";

test("ChatGPT account Responses binds both halves of a long foreign tool ID", () => {
  const long = "call_" + "x".repeat(80);
  const input = [
    { type: "function_call", call_id: long, name: "Read", arguments: "{}" },
    { type: "function_call_output", call_id: long, output: "result" },
    { type: "function_call", call_id: "short", name: "Read", arguments: "{}" },
  ];
  const prepared = prepareResponses({ input }, "chatgpt-api").input as typeof input;
  assert.match(prepared[0]!.call_id, /^[a-f0-9]{64}$/u);
  assert.equal(prepared[1]!.call_id, prepared[0]!.call_id);
  assert.equal(prepared[2]!.call_id, "short");
  assert.equal(input[0]!.call_id, long);
});

test("Codex replays items without response status/id and leaves the transcript untouched", () => {
  const input = [
    {
      type: "message",
      role: "assistant",
      id: "old-message",
      status: "completed",
      content: [{ type: "output_text", text: "fixture" }],
    },
    {
      type: "function_call",
      id: "old-call",
      status: "completed",
      call_id: "pair",
      name: "Read",
      arguments: "{}",
    },
    {
      type: "function_call_output",
      id: "old-output",
      status: "completed",
      call_id: "pair",
      output: "result",
    },
    { type: "reasoning", id: "old-reasoning", status: "incomplete", encrypted_content: "fixture" },
  ];
  const before = structuredClone(input);
  const out = prepareResponses({ model: "fixture", input }, "codex");
  assert.deepEqual(input, before);
  assert.ok(
    (out.input as Record<string, unknown>[]).every(
      (item) => !("status" in item) && !("id" in item),
    ),
  );
  assert.equal((out.input as Record<string, unknown>[])[1]!.call_id, "pair");
  assert.equal((out.input as Record<string, unknown>[])[2]!.output, "result");
});
