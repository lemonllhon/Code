import assert from "node:assert/strict";
import { test } from "node:test";
import { createVoicePacketWriter } from "./voicePackets.js";
import { processVoiceAdapterEvent } from "./voiceDictationEventHandler.js";
import type { VoiceDictationEvent } from "../model/voiceInputTypes.js";

test("voice packet writer orders 16k PCM16LE and awaits the last partial packet", async () => {
  const writes: Uint8Array[] = [];
  let inFlight = 0;
  const writer = createVoicePacketWriter(async (seq, data) => {
    assert.equal(seq, writes.length);
    assert.equal(inFlight++, 0);
    await Promise.resolve();
    writes.push(data);
    inFlight--;
  }, assert.fail);
  writer.append(new Float32Array([-2, 1, 0, 0.5]));
  writer.append(new Float32Array(3197));
  await writer.finish();
  assert.deepEqual(
    writes.map((p) => p.length),
    [3200, 3200, 2],
  );
  assert.deepEqual(Array.from(writes[0]!.slice(0, 8)), [0, 128, 255, 127, 0, 0, 0, 64]);
});

test("cancelling capture invalidates queued packets without flushing the tail", async () => {
  const sent: number[] = [];
  const writer = createVoicePacketWriter(async (seq) => {
    sent.push(seq);
  }, assert.fail);
  writer.append(new Float32Array(3203));
  writer.cancel();
  await writer.finish();
  assert.deepEqual(sent, []);
});

test("stale errors, ready and out-of-order finals cannot terminate a replacement recognizer", () => {
  const attempt = { attemptId: "a", generation: 2, lastSeq: 8, committed: false };
  const dispatch = (event: VoiceDictationEvent) =>
    processVoiceAdapterEvent({
      attempt,
      event,
      currentInterimText: "keep",
      onPatch: () => assert.fail("late patch"),
      onCommitFinal: () => assert.fail("late final"),
      onTerminate: () => assert.fail("late error"),
      onReset: () => assert.fail("reset"),
    });
  dispatch({ attemptId: "a", type: "error", code: "network_error", generation: 1 });
  dispatch({ attemptId: "a", type: "ready", channelId: "x", channelName: "x", generation: 1 });
  dispatch({ attemptId: "a", type: "final", seq: 7, text: "stale", generation: 2 });
  assert.equal(attempt.lastSeq, 8);
});
test("stop at the audio sample boundary even if the renderer timer is suspended", async () => {
  let bytes = 0,
    limits = 0;
  const writer = createVoicePacketWriter(
    async (_seq, data) => {
      bytes += data.length;
    },
    assert.fail,
    () => {
      limits++;
    },
  );
  for (let second = 0; second < 121; second++) {
    writer.append(new Float32Array(16001));
    for (let j = 0; j < 50; j++) await Promise.resolve();
  }
  await writer.finish();
  assert.equal(bytes, 120 * 32000);
  assert.equal(limits, 1);
});
