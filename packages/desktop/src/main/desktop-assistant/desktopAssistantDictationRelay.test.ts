import assert from "node:assert/strict";
import test from "node:test";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import {
  createDesktopAssistantDictationRelay,
  type DesktopAssistantDictationPort,
} from "./desktopAssistantDictationRelay.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

const binding = { bindingId: "binding", bindingGeneration: 1 };
const start = (attemptId: string, continuous = false) => ({
  type: "assistant.dictationStart" as const,
  ...binding,
  requestId: "request-" + attemptId,
  targetKey: "assistant",
  attemptId,
  continuous,
});
const frame = (attemptId: string, seq = 0) => ({
  type: "assistant.dictationAudio" as const,
  ...binding,
  attemptId,
  seq,
  pcmBase64: Buffer.alloc(640, 1).toString("base64"),
});
const finish = (attemptId: string) => ({
  type: "assistant.dictationFinish" as const,
  ...binding,
  requestId: "finish-" + attemptId,
  attemptId,
});
const final = (attemptId: string) => ({
  attemptId,
  channelGeneration: 1,
  eventSeq: 1,
  kind: "final" as const,
  text: "打开设置",
});

function fixture(port: Partial<DesktopAssistantDictationPort> = {}) {
  const events: Extract<HostToAssistantMessage, { type: "host.dictationEvent" }>[] = [];
  const captureLease = createLocalAudioCaptureLease();
  const calls: string[] = [];
  const relay = createDesktopAssistantDictationRelay({
    assistantHolderId: "assistant-test",
    captureLease,
    port: {
      async startDictation({ attemptId }) {
        calls.push("start:" + attemptId);
      },
      async pushAudio({ attemptId, seq }) {
        calls.push("audio:" + attemptId + ":" + seq);
      },
      async finishDictation({ attemptId }) {
        calls.push("finish:" + attemptId);
      },
      async cancelDictation({ attemptId }) {
        calls.push("cancel:" + attemptId);
      },
      ...port,
    },
    send(msg) {
      if (msg.type === "host.dictationEvent") events.push(msg);
      return true;
    },
    sendError() {
      assert.fail("unexpected protocol error");
    },
    isBindingCurrent: (id, gen) => id === binding.bindingId && gen === binding.bindingGeneration,
  });
  return { relay, captureLease, events, calls };
}

test("slow startup and slow last frame serialize before one finish, only a current final is delivered", async () => {
  const started = Promise.withResolvers<void>();
  const pushing = Promise.withResolvers<void>();
  const pushed = Promise.withResolvers<void>();
  const { relay, events, calls, captureLease } = fixture({
    async startDictation() {
      await started.promise;
    },
    async pushAudio({ seq }) {
      calls.push("push:" + seq);
      if (seq === 1) {
        pushing.resolve();
        await pushed.promise;
      }
    },
  });
  const open = relay.handleStart("owner", start("one"));
  relay.handleAudio(frame("one"));
  relay.handleAudio(frame("one", 1));
  const end = relay.handleFinish(finish("one"));
  const duplicate = relay.handleFinish(finish("one"));
  relay.handleAudio(frame("one", 2));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, []);
  started.resolve();
  await open;
  await pushing.promise;
  assert.deepEqual(calls, ["push:0", "push:1"]);
  assert.equal(relay.forwardEvent(final("one")), false);
  pushed.resolve();
  await Promise.all([end, duplicate]);
  assert.deepEqual(calls, ["push:0", "push:1", "finish:one"]);
  assert.ok(captureLease.current());
  assert.equal(relay.forwardEvent(final("one")), true);
  assert.equal(relay.forwardEvent(final("one")), false);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["ready", "final"],
  );
  assert.equal(captureLease.current(), null);
});

test("continuous silence reserves the mic locally and successive sentences keep the same lease", async () => {
  const { relay, events, calls, captureLease } = fixture();
  for (const id of ["one", "two"]) {
    await relay.handleStart("owner", start(id, true));
    const ready = events.at(-1);
    assert.equal(ready?.kind, "ready");
    assert.equal(ready?.channelGeneration, 0);
    assert.equal(ready?.eventSeq, 0);
    assert.equal(captureLease.current()?.generation, 1);
    assert.equal(calls.includes("start:" + id), false);
    relay.handleAudio(frame(id));
    await relay.handleFinish(finish(id));
    assert.equal(relay.forwardEvent(final(id)), true);
    assert.equal(relay.forwardEvent(final(id)), false);
    assert.equal(captureLease.current()?.generation, 1);
    assert.equal(captureLease.acquire({ holderKind: "window", holderId: "win" }).acquired, false);
  }
  await relay.handleCancel("two");
  assert.equal(captureLease.current(), null);
  assert.deepEqual(calls, [
    "start:one",
    "audio:one:0",
    "finish:one",
    "start:two",
    "audio:two:0",
    "finish:two",
  ]);
});

test("cancel during finishing suppresses late events and does not affect a subsequent run", async () => {
  const finishing = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const { relay, events, calls, captureLease } = fixture({
    async finishDictation() {
      finishing.resolve();
      await done.promise;
    },
  });
  await relay.handleStart("owner", start("one"));
  const end = relay.handleFinish(finish("one"));
  await finishing.promise;
  await relay.handleCancel("one");
  assert.deepEqual(calls, ["start:one", "cancel:one"]);
  await relay.handleStart("owner", start("two", true));
  done.reject(new Error("old failed"));
  await end;
  assert.equal(relay.forwardEvent(final("one")), false);
  await relay.handleFinish({ ...finish("two"), bindingGeneration: 2 });
  relay.handleAudio({ ...frame("two"), bindingId: "stale" });
  await relay.handleStart("owner", { ...start("stale"), bindingGeneration: 2 });
  assert.deepEqual(
    events.map((e) => e.kind),
    ["ready", "ready"],
  );
  assert.equal(captureLease.current()?.generation, 2);
  await relay.cancelActive(true);
  assert.equal(captureLease.current(), null);
  assert.deepEqual(calls, ["start:one", "cancel:one"]);
});

test("slow canceled start cannot push frames or signal an error on its successor", async () => {
  const gate = Promise.withResolvers<void>();
  const { relay, events, calls } = fixture({
    async startDictation({ attemptId }) {
      if (attemptId === "old") await gate.promise;
    },
  });
  const opening = relay.handleStart("owner", start("old"));
  relay.handleAudio(frame("old"));
  await relay.handleCancel("old");
  await relay.handleStart("owner", start("new"));
  relay.handleAudio(frame("new"));
  await relay.handleFinish(finish("new"));
  gate.reject(new Error("too late"));
  await opening;
  assert.deepEqual(calls, ["cancel:old", "audio:new:0", "finish:new"]);
  assert.deepEqual(
    events.map((e) => e.attemptId),
    ["new"],
  );
  assert.equal(relay.forwardEvent(final("new")), true);
});

test("provider errors and a rejected push terminate exactly once and release the mic", async () => {
  const { relay, calls, events, captureLease } = fixture({
    async pushAudio() {
      throw new Error("push failed");
    },
  });
  await relay.handleStart("owner", start("new", true));
  relay.handleAudio(frame("new"));
  await relay.handleFinish(finish("new"));
  assert.equal(captureLease.current(), null);
  assert.deepEqual(calls, ["start:new", "cancel:new"]);
  assert.deepEqual(
    events.map((e) => e.kind),
    ["ready", "error"],
  );
  assert.equal(relay.forwardEvent({ ...final("new"), kind: "error" }), false);
});

test("real ready precedes recording and stale captions cannot become voice controls", async () => {
  const gate = Promise.withResolvers<void>();
  const { relay, events } = fixture({
    async startDictation() {
      await gate.promise;
    },
  });
  const opening = relay.handleStart("owner", start("once"));
  assert.equal(events.length, 0);
  const real = { attemptId: "once", channelGeneration: 1, eventSeq: 0 };
  assert.equal(relay.forwardEvent({ ...real, kind: "ready" }), true);
  gate.resolve();
  await opening;
  assert.equal(relay.forwardEvent({ ...real, kind: "interim", eventSeq: 2, text: "解释" }), true);
  assert.equal(relay.forwardEvent({ ...real, kind: "interim", eventSeq: 1, text: "停止" }), false);
  assert.equal(
    relay.forwardEvent({ ...real, kind: "fallback", channelGeneration: 2, eventSeq: 3 }),
    true,
  );
  await relay.handleFinish(finish("once"));
  assert.equal(relay.forwardEvent(final("once")), false);
  assert.equal(relay.forwardEvent({ ...final("once"), channelGeneration: 2, eventSeq: 3 }), true);
  assert.deepEqual(
    events.map((e) => [e.kind, e.eventSeq]),
    [
      ["ready", 0],
      ["interim", 2],
      ["fallback", 3],
      ["final", 4],
    ],
  );
});

test("only empty completed speech keeps a continuous lease, ordinary cancellation closes it", async () => {
  const { relay, events, captureLease } = fixture();
  for (const id of ["empty", "abort"]) {
    await relay.handleStart("owner", start(id, true));
    relay.handleAudio(frame(id));
    await relay.handleFinish(finish(id));
    const { text: _, ...event } = final(id);
    assert.equal(
      relay.forwardEvent({
        ...event,
        kind: "error",
        reasonCode: id === "empty" ? "no_speech" : "aborted",
      }),
      true,
    );
    assert.equal(events.at(-1)?.kind, id === "empty" ? "final" : "error");
    assert.equal(events.at(-1)?.text, undefined);
    assert.equal(!!captureLease.current(), id === "empty");
  }
});
