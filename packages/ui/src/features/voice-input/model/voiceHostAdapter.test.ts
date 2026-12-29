import assert from "node:assert/strict";
import { test } from "node:test";
import type { IVoiceInputService } from "@lcode/services";
import { createVoiceHostAdapter } from "./voiceHostAdapter.js";
import { useVoiceInputStore } from "./voiceInputStore.js";
import { buildVoiceChannelFromDraft } from "./voiceInputChannelBuilder.js";
import type { VoiceDictationEvent } from "./voiceInputTypes.js";

function setup() {
  const listeners = new Set<(ev: VoiceDictationEvent) => void>();
  const saved: number[] = [];
  const a = buildVoiceChannelFromDraft({
    kind: "funasr",
    name: "office",
    funasr: { url: "ws://localhost:10096" },
    enabled: false,
    remoteConsentAccepted: true,
    allowAsFallback: true,
  });
  let snapshot = {
    schemaVersion: 1 as const,
    revision: 1,
    channels: [a],
    localModels: [],
    isServerLocal: true,
  };
  const service = {
    onDidDictation: (fn) => {
      listeners.add(fn);
      return {
        dispose() {
          listeners.delete(fn);
        },
      };
    },
    onDidChangeVoice: () => ({ dispose() {} }),
    getSnapshot: async () => snapshot,
    saveConfig: async (rev, channels) => {
      saved.push(rev);
      if (rev !== snapshot.revision) throw Error("conflict");
      snapshot = { ...snapshot, revision: rev + 1, channels };
      return snapshot;
    },
    startDictation: async () => {},
    cancelDictation: async () => {},
    probeChannel: async () => ({ ok: true }),
    pushAudio: async () => {},
    finishDictation: async () => {},
    downloadLocalModel: async () => ({ ok: true }),
    cancelLocalModelDownload: async () => {},
    deleteLocalModel: async () => ({ ok: true }),
  } satisfies IVoiceInputService;
  const adapter = createVoiceHostAdapter(service);
  return {
    adapter,
    saved,
    listeners,
    mutate() {
      snapshot = { ...snapshot, revision: snapshot.revision + 1 };
    },
  };
}
test("host writes are serial, conflict refreshes authoritative snapshot without retrying a stale edit", async () => {
  const { adapter, saved, mutate } = setup();
  await adapter.connect();
  const first = adapter.changeConfig((channels) => channels.map((c) => ({ ...c, name: "one" })));
  const second = adapter.changeConfig((channels) =>
    channels.map((c) => ({ ...c, name: c.name + " two" })),
  );
  await Promise.all([first, second]);
  assert.deepEqual(saved, [1, 2]);
  assert.equal(useVoiceInputStore.getState().channels[0]?.name, "one two");
  mutate();
  await assert.rejects(adapter.changeConfig(() => []));
  assert.equal(useVoiceInputStore.getState().revision, 4);
  assert.equal(useVoiceInputStore.getState().channels.length, 1);
  adapter.dispose();
});
test("only the initiating attempt receives dictation events, even around cancel and disconnect", async () => {
  const { adapter, listeners } = setup();
  await adapter.connect();
  let events = 0;
  await adapter.startDictation({
    attemptId: "a",
    targetKey: "draft",
    channels: [],
    onEvent: () => {
      events++;
    },
  });
  const send = (attemptId: string) =>
    listeners.forEach((fn) =>
      fn({ type: "interim", attemptId, generation: 1, text: "test", seq: 1 }),
    );
  send("unknown");
  send("a");
  await adapter.cancelDictation("a");
  send("a");
  assert.equal(events, 1);
  adapter.dispose();
  assert.equal(listeners.size, 0);
});
test("stale errors and finals cannot detach the live Host subscription", async () => {
  const { adapter, listeners } = setup();
  await adapter.connect();
  const events: string[] = [];
  await adapter.startDictation({
    attemptId: "x",
    targetKey: "draft",
    channels: [],
    onEvent: (event) => events.push(event.type),
  });
  const dispatch = (e: VoiceDictationEvent) => listeners.forEach((fn) => fn(e));
  dispatch({ attemptId: "x", type: "ready", generation: 1, channelId: "one", channelName: "one" });
  dispatch({
    attemptId: "x",
    type: "fallback",
    generation: 2,
    channelId: "two",
    channelName: "two",
    reason: "timeout",
  });
  dispatch({ attemptId: "x", type: "error", generation: 1, code: "network_error" });
  dispatch({ attemptId: "x", type: "interim", generation: 2, seq: 2, text: "preview" });
  dispatch({ attemptId: "x", type: "final", generation: 2, seq: 1, text: "stale" });
  dispatch({ attemptId: "x", type: "final", generation: 2, seq: 3, text: "final" });
  dispatch({ attemptId: "x", type: "final", generation: 2, seq: 4, text: "duplicate" });
  assert.deepEqual(events, ["ready", "fallback", "interim", "final"]);
  adapter.dispose();
});
