import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor, sseData } from "./vendor-test-support.ts";

const { makeAnthropicStream } = await loadPatchedVendor("agy-cli/index.mjs", [
  "makeAnthropicStream",
]);
const marker = '[tool call Read id=toolu_fixture args={"file_path":"fixture.txt"}]';
const toolResult = { type: "tool_result", tool_use_id: "toolu_previous", content: "fixture" };

async function run({ chunks = [marker], continuation = true, stopReason = "end_turn", call } = {}) {
  const events = chunks.map((text) => ({ type: "text", text }));
  if (call) events.push({ type: "tool", call });
  else events.push({ type: "result", result: { stopReason } });
  let finalized = 0;
  let stopped = 0;
  const proc = {
    finalizeTurn: () => finalized++,
    stop: async () => stopped++,
    recordAssistantResponse() {},
  };
  const turn = {
    events,
    done: true,
    async next() {
      return events.shift();
    },
    detach() {},
    recordResponseUsage() {},
    fail(error) {
      throw error;
    },
  };
  const body = {
    model: "fixture",
    tools: [{ name: "Read" }],
    messages: [
      {
        role: "user",
        content: continuation ? [toolResult] : [{ type: "text", text: "fixture input" }],
      },
    ],
  };
  const step = { settled: true, usage: {} };
  const wire = sseData(
    await new Response(makeAnthropicStream(proc, turn, body, "msg", undefined, step)).text(),
  );
  return { wire, finalized, stopped };
}

test("a split, text-only tool imitation ends the continuation with a terminal error", async () => {
  const { wire, finalized, stopped } = await run({
    chunks: [marker.slice(0, 4), marker.slice(4), "\r\n", marker],
  });
  const error = wire.find((event) => event.type === "error")?.error;
  assert.equal(error?.code, 400);
  assert.equal(error?.noRetry, true);
  assert.match(error?.message ?? "", /no tools were executed/i);
  assert.equal(
    wire.some((event) => event.type === "message_stop"),
    false,
  );
  assert.equal(
    wire.some((event) => event.content_block?.type === "tool_use"),
    false,
  );
  assert.equal(finalized, 1);
  assert.equal(stopped, 1);
});

test("normal prose, Markdown, other request modes and cancellation keep their original terminal events", async () => {
  for (const input of [
    { chunks: ["Example:\n", marker] },
    { chunks: ["```text\n", marker, "\n```"] },
    { chunks: [`    ${marker}`] },
    { chunks: [marker.replace("Read", "Unavailable")] },
    { continuation: false },
    { stopReason: "cancelled" },
    { stopReason: "max_tokens" },
  ]) {
    const { wire, stopped } = await run(input);
    assert.equal(
      wire.some((event) => event.type === "error"),
      false,
    );
    assert.equal(
      wire.some((event) => event.type === "message_stop"),
      true,
    );
    assert.equal(stopped, 0);
  }
});

test("a structured tool immediately follows the existing tool_use path", async () => {
  const { wire, stopped } = await run({
    call: { id: "toolu_current", name: "Read", arguments: { file_path: "fixture.txt" } },
  });
  assert.equal(wire.filter((event) => event.content_block?.type === "tool_use").length, 1);
  assert.equal(
    wire.find((event) => event.type === "message_delta")?.delta?.stop_reason,
    "tool_use",
  );
  assert.equal(stopped, 0);
});
