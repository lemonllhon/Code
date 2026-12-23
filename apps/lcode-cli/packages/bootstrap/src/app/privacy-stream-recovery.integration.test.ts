import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { SessionEventType as E, type SessionEvent } from "@lcode/contracts";
import { matrixFixture, syntheticSecret } from "./testing/global-policy-wire-fixture.js";
import { wireReply } from "./testing/global-policy-wire-response.js";

function stream(frames: object[]) {
  return {
    type: "text/event-stream",
    body: frames
      .map((frame, i) => `data: ${JSON.stringify({ sequence_number: i, ...frame })}\n\n`)
      .join(""),
  };
}

function writeFileCall(path: string) {
  const item = {
    type: "function_call",
    id: "fc_write",
    call_id: "call_write",
    name: "Write",
    arguments: JSON.stringify({ file_path: path, content: "written once" }),
    status: "completed",
  };
  return stream([
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { ...item, arguments: "", status: "in_progress" },
    },
    {
      type: "response.function_call_arguments.delta",
      item_id: item.id,
      output_index: 0,
      delta: item.arguments,
    },
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_write",
        status: "completed",
        output: [item],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    },
  ]);
}

const fragment = "private-unfinished-reasoning!";
function interruptedReasoning() {
  // #29 在第 12 段后断开，缺少推理块结束事件，签名仍未确定。
  const part = { item_id: "rs_fixture", output_index: 0, summary_index: 0 };
  const error = { code: "server_error", message: "Peer disconnected" };
  return stream([
    {
      type: "response.output_item.added",
      output_index: 0,
      item: { id: part.item_id, type: "reasoning", status: "in_progress", summary: [] },
    },
    {
      type: "response.reasoning_summary_part.added",
      ...part,
      part: { type: "summary_text", text: "" },
    },
    ...Array.from({ length: 12 }, () => ({
      type: "response.reasoning_summary_text.delta",
      ...part,
      delta: fragment,
    })),
    { type: "response.failed", response: { id: "resp_cut", status: "failed", error } },
  ]);
}

test(
  "privacy-protected Responses recovers after unfinished reasoning without repeating Write",
  { timeout: 30000 },
  async (t) => {
    const f = await matrixFixture(t, "on", ["Write"]);
    const path = join(f.dir, "once.txt");
    const events: SessionEvent[] = [];
    f.setReply((api, _token, streaming) => {
      if (f.requests.length === 1) return writeFileCall(path);
      if (f.requests.length === 2) return interruptedReasoning();
      return wireReply(api, "Recovered safely.", streaming);
    });
    await f.app.runtime.setExecutionState({ mode: "yolo" });
    await f.app.setModel(
      {
        providerId: "custom:openai-responses",
        modelId: "fixture",
        options: { reasoningLevel: "off", speed: "default" },
      },
      { transient: true },
    );
    await f.app.submitPrompt(`Write once.txt and summarize. api_key=${syntheticSecret}`, {
      abortSignal: t.signal,
      onEvent(event) {
        events.push(event);
      },
    });

    assert.equal(await readFile(path, "utf8"), "written once");
    assert.equal(f.requests.length, 3);
    const continuations = f.requests.slice(1).map(({ body }) => {
      const input: { type?: string; call_id?: string }[] = JSON.parse(body).input;
      const output = input.filter((m) => m.type === "function_call_output");
      assert.deepEqual(
        output.map((m) => m.call_id),
        ["call_write"],
      );
      return output;
    });
    assert.deepEqual(continuations[1], continuations[0]);
    for (const { body } of f.requests) {
      assert.ok(body.includes("{{LCODE_") && !body.includes(syntheticSecret));
      assert.ok(!body.includes(fragment));
    }
    for (const type of [
      E.TurnStarted,
      E.ToolCallStarted,
      E.ToolCallResult,
      E.StreamRecoveryRetryStarted,
      E.TurnComplete,
    ])
      assert.equal(events.filter((event) => event.type === type).length, 1, type);
    const discarded = events.find((event) => event.type === E.StreamRecoveryTailDiscarded);
    assert.partialDeepStrictEqual(discarded?.payload, {
      discardedReasoningBytes: 12 * Buffer.byteLength(fragment),
      discardedTextBytes: 0,
    });
    const transcript = await f.app.loadSessionTranscript();
    assert.equal(transcript.filter((m) => m.role === "user").length, 1);
    assert.equal(transcript.at(-1)?.content, "Recovered safely.");
    assert.ok(!JSON.stringify([events, transcript]).includes(fragment));
  },
);
