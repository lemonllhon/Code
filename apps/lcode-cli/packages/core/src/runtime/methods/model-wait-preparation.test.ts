import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTask } from "node:timers/promises";
import { SessionEventType } from "@lcode/contracts";
import type { AgentRuntimeInternal } from "../internal.js";
import { createModelStatusSink } from "./model-status.js";
import { createModelWaitPreparation } from "./model-wait-preparation.js";
import { createModelStreamingEventWriter } from "./model-streaming-event-queue.js";

test("stop while status publication is pending prevents an orphaned wait task", async () => {
  let started = false;
  const wait = createModelWaitPreparation({
    signal: new AbortController().signal,
    async prepare() {
      started = true;
      return {};
    },
    async publish() {
      assert.fail("cancelled before work");
    },
  });
  wait.cancel();
  wait.start("late");
  await nextTask();
  assert.equal(started, false);
});

test("visible stream content cancels preparation before outstanding writes drain", async () => {
  for (const kind of [
    "text_delta",
    "reasoning_delta",
    "tool_input_start",
    "tool_call",
    "finish",
  ] as const) {
    const release = Promise.withResolvers<void>();
    let cancellations = 0;
    const writer = createModelStreamingEventWriter(
      {
        emitModelStreamingEvent: () => release.promise,
      } as unknown as AgentRuntimeInternal,
      {
        events: [],
        traceContext: {} as Parameters<typeof createModelStatusSink>[0],
        waitPreparation: {
          start() {},
          cancel() {
            cancellations++;
          },
        },
      },
    );
    await writer.enqueueStreamingEvent({ kind: "text_start", delta: "", done: false });
    await writer.enqueueStreamingEvent({ kind: "reasoning_delta", delta: " ", done: false });
    assert.equal(cancellations, 0);
    await writer.enqueueStreamingEvent({
      kind,
      delta: kind.endsWith("_delta") ? "visible" : "",
      done: kind === "finish",
    });
    assert.equal(cancellations, 1);
    release.resolve();
    await writer.enqueueStreamingEventAndDrain({ kind: "finish", delta: "", done: true });
    assert.equal(cancellations, 1);
  }
});

test("request admission is published first and late work cannot steal a retry", async () => {
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const attempts: AbortSignal[] = [];
  const published: string[] = [];
  const waitPreparation = createModelWaitPreparation({
    signal: new AbortController().signal,
    async prepare(signal) {
      attempts.push(signal);
      if (attempts.length === 1) {
        started.resolve();
        await first.promise;
      }
      return { changedFiles: 1 };
    },
    async publish(requestId, work) {
      assert.equal(work.changedFiles, 1);
      published.push(requestId);
      done.resolve();
    },
  });
  const recorded = Promise.withResolvers<void>();
  const runtime = {
    logModelNetworkStatus() {},
    createEvent: (type: string) => ({ type }),
    async appendEvent(event: { type: string }) {
      assert.equal(event.type, SessionEventType.ModelNetworkStatus);
      await recorded.promise;
    },
  } as unknown as AgentRuntimeInternal;
  const sink = createModelStatusSink.call(
    runtime,
    {} as Parameters<typeof createModelStatusSink>[0],
    [],
    { waitPreparation },
  );
  const emit = (type: string, requestId: string) =>
    sink.publish({ type, requestId, querySource: "main_turn" } as Parameters<
      typeof sink.publish
    >[0]);
  const publishing = emit("model_request_started", "r1");
  await nextTask();
  assert.equal(attempts.length, 0);
  recorded.resolve();
  await publishing;
  await started.promise;
  await emit("model_request_started", "r1");
  await emit("model_request_failed", "r1");
  assert.equal(attempts[0]?.aborted, true);
  await emit("model_request_started", "r2");
  await emit("model_request_completed", "r1");
  await done.promise;
  first.resolve();
  await nextTask();
  assert.equal(attempts.length, 2);
  assert.deepEqual(published, ["r2"]);
});

test("waiting work stops before its first slice and in flight, never fabricates a result", async () => {
  for (const action of ["stop", "switch", "empty", "failure", "invalid", "late"] as const) {
    const controller = new AbortController();
    const calls: string[] = [];
    const pending = Promise.withResolvers<void>();
    const wait = createModelWaitPreparation({
      signal: controller.signal,
      async prepare() {
        calls.push("work");
        if (action === "failure") throw new Error("test");
        if (action === "late") await pending.promise;
        return action === "empty" ? {} : { changedFiles: action === "invalid" ? -1 : 1 };
      },
      async publish() {
        calls.push("publish");
      },
    });
    wait.start("one");
    if (action === "stop") wait.cancel();
    if (action === "switch") controller.abort();
    await nextTask();
    if (action === "late") {
      wait.cancel();
      pending.resolve();
      await nextTask();
    }
    assert.deepEqual(calls, action === "stop" || action === "switch" ? [] : ["work"]);
  }
});
