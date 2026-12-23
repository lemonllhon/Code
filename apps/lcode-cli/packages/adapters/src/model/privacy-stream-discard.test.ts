import assert from "node:assert/strict";
import test from "node:test";
import { runWithModelInvocationContext, type ModelEvent } from "@lcode/contracts";
// 桌面打包使用根工作区的编译器，默认标准库缺少 Array.fromAsync 声明，统一复用夹具的异步迭代。
import { collect, replayFixture, request } from "./privacy-replay.fixture.js";

function observe(source: () => AsyncIterable<ModelEvent>) {
  const discarded: unknown[] = [];
  const stream = runWithModelInvocationContext(
    { onStreamOutputDiscarded: (output) => discarded.push(output) },
    source,
  );
  return { discarded, stream };
}

for (const mode of ["throw", "error"] as const) {
  test(`privacy reports only undelivered bytes on source ${mode}, never the buffered events`, async (t) => {
    const f = await replayFixture(t);
    const failure = new Error("Peer disconnected");
    f.reply.stream = async function* () {
      yield { type: "reasoning_delta", text: "delivered" };
      yield { type: "reasoning_end", id: "" };
      yield { type: "reasoning_start", id: "r" };
      for (let i = 0; i < 12; i++) yield { type: "reasoning_delta", id: "r", text: "片段" };
      yield { type: "text_delta", text: "hidden" };
      yield { type: "text_delta", text: "\n" };
      yield { type: "tool_input_delta", id: "local", delta: "partial" };
      if (mode === "throw") throw failure;
      yield { type: "error", error: failure };
    };
    const { stream, discarded } = observe(() => f.wrap().streamText(request));
    const events: ModelEvent[] = [];
    const consume = async () => {
      for await (const event of stream) events.push(event);
    };
    if (mode === "throw") await assert.rejects(consume(), (e) => e === failure);
    else await consume();
    assert.deepEqual(discarded, [
      { reasoningBytes: 72, textBytes: 7, providerExecutionObserved: false },
    ]);
    assert.deepEqual(events, [
      { type: "reasoning_delta", text: "delivered" },
      { type: "reasoning_end", id: "" },
      ...(mode === "error" ? [{ type: "error", error: failure }] : []),
    ]);
  });
}

test("an error does not drain a pending text placeholder into history", async (t) => {
  const f = await replayFixture(t);
  const error = new Error("Peer disconnected");
  f.reply.stream = async function* () {
    yield { type: "text_delta", id: "part", text: "{{LCODE_" };
    yield { type: "error", error };
  };
  const { stream, discarded } = observe(() => f.wrap().streamText(request));
  assert.deepEqual(await collect(stream), [{ type: "error", error }]);
  assert.deepEqual(discarded, [
    { reasoningBytes: 0, textBytes: 8, providerExecutionObserved: false },
  ]);
});

test("provider execution buffered behind reasoning fences replay without publishing a tool", async (t) => {
  const f = await replayFixture(t);
  f.reply.stream = async function* () {
    yield { type: "reasoning_delta", text: "x" };
    yield {
      type: "tool_call",
      toolCall: { id: "t", name: "remote", input: {}, providerExecuted: true },
    };
    throw new Error("Peer disconnected");
  };
  const { stream, discarded } = observe(() => f.wrap().streamText(request));
  await assert.rejects(collect(stream), /Peer disconnected/);
  assert.deepEqual(discarded, [
    { reasoningBytes: 1, textBytes: 0, providerExecutionObserved: true },
  ]);
});

test("interrupting a single request preserves only the risk of a buffered provider execution", async (t) => {
  const f = await replayFixture(t);
  const controller = new AbortController();
  f.reply.stream = async function* () {
    yield { type: "reasoning_delta", text: "unfinished" };
    yield { type: "tool_input_start", id: "t", toolName: "remote", providerExecuted: true };
    controller.abort();
  };
  const { stream, discarded } = observe(() =>
    f.wrap().streamText({ ...request, abortSignal: controller.signal }),
  );
  await assert.rejects(collect(stream), /abort/iu);
  assert.deepEqual(discarded, [
    { reasoningBytes: 0, textBytes: 0, providerExecutionObserved: true },
  ]);
});

test("cancel, empty reasoning, local input alone and normal finish do not report lost output", async (t) => {
  const f = await replayFixture(t);
  for (const mode of ["cancel", "empty", "input", "finish"] as const) {
    const controller = new AbortController();
    f.reply.stream = async function* () {
      if (mode === "input") yield { type: "tool_input_delta", id: "local", delta: "partial" };
      else yield { type: "reasoning_delta", text: mode === "empty" ? "" : "x" };
      if (mode === "finish") {
        yield { type: "finish", finishReason: "stop", usage: {} };
        return;
      }
      if (mode === "cancel") controller.abort();
      throw new Error("Peer disconnected");
    };
    const { stream, discarded } = observe(() =>
      f.wrap().streamText({ ...request, abortSignal: controller.signal }),
    );
    if (mode === "finish") await collect(stream);
    else await assert.rejects(collect(stream), /Peer disconnected|abort/iu);
    assert.deepEqual(discarded, [], mode);
  }
});
