import assert from "node:assert/strict";
import test from "node:test";
import type { IVoiceInputService } from "@lcode/services";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import { createDesktopAssistantDictationPort } from "./desktopAssistantDictationPort.js";
import { createDesktopAssistantDictationRelay } from "./desktopAssistantDictationRelay.js";
import { createLocalAudioCaptureLease } from "./localAudioCaptureLease.js";

test("reused Rust attempt ids remain isolated on RPC, including canceled starts and empty speech", async (t) => {
  const hostIds: string[] = [];
  const canceled: string[] = [];
  const gate = Promise.withResolvers<void>();
  let emit!: Parameters<IVoiceInputService["onDidDictation"]>[0];
  let generation = 1;
  const forwarded: Extract<HostToAssistantMessage, { type: "host.dictationEvent" }>[] = [];
  const lease = createLocalAudioCaptureLease();
  const connection = createDesktopAssistantDictationPort(
    {
      onDidDictation(listener) {
        emit = listener;
        return { dispose() {} };
      },
      async startDictation(id) {
        hostIds.push(id);
        if (hostIds.length === 1) await gate.promise;
        emit({
          type: "ready",
          attemptId: id,
          channelId: "local",
          channelName: "offline",
          generation: 1,
        });
      },
      async pushAudio(id) {
        assert.equal(id, hostIds.at(-1));
      },
      async finishDictation(id) {
        assert.equal(id, hostIds.at(-1));
        if (hostIds.length === 3)
          emit({ type: "error", generation: 1, attemptId: id, code: "aborted" });
      },
      async cancelDictation(id) {
        canceled.push(id);
      },
    },
    (event) => relay.forwardEvent(event),
  );
  t.after(() => connection.dispose());
  const relay = createDesktopAssistantDictationRelay({
    assistantHolderId: "assistant",
    captureLease: lease,
    port: connection.port,
    send(message) {
      if (message.type === "host.dictationEvent") forwarded.push(message);
    },
    sendError() {
      assert.fail("unexpected error");
    },
    isBindingCurrent: (_id, g) => g === generation,
  });
  const msg = () => ({
    bindingId: "binding-" + generation,
    bindingGeneration: generation,
    attemptId: "rust-counter-1",
    requestId: "r",
  });
  const start = () =>
    relay.handleStart("host", {
      ...msg(),
      type: "assistant.dictationStart",
      targetKey: "assistant",
    });
  const finish = () => relay.handleFinish({ ...msg(), type: "assistant.dictationFinish" });
  const old = start();
  await relay.cancelActive(true);
  generation++;
  await start();
  assert.notEqual(hostIds[0], hostIds[1]);
  assert.deepEqual(canceled, [hostIds[0]]);
  gate.resolve();
  await old;
  relay.handleAudio({
    ...msg(),
    type: "assistant.dictationAudio",
    seq: 0,
    pcmBase64: Buffer.alloc(640, 1).toString("base64"),
  });
  await finish();
  for (const attemptId of [hostIds[0]!, hostIds[1]!, hostIds[1]!]) {
    emit({
      type: "final",
      attemptId,
      generation: 1,
      seq: 1,
      text: attemptId === hostIds[0] ? "stale" : "current",
    });
  }
  assert.deepEqual(
    forwarded.map((e) => [e.attemptId, e.kind, e.text]),
    [
      ["rust-counter-1", "ready", undefined],
      ["rust-counter-1", "final", "current"],
    ],
  );
  assert.equal(lease.current(), null);
  generation++;
  await start();
  await finish();
  assert.equal(forwarded.at(-1)?.kind, "error");
  assert.equal(lease.current(), null);
});
