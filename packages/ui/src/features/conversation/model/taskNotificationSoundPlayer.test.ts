import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SOUNDS,
  normalizeSoundLibrary,
  type SoundLibrary,
} from "./taskNotificationSoundLibrary.js";
import { TaskSoundPlayer } from "./taskNotificationSoundPlayer.js";

function fixture(read: () => Promise<SoundLibrary>) {
  const played: string[] = [];
  let enabled = true;
  const player = new TaskSoundPlayer({
    read,
    enabled: () => enabled,
    builtin: (id) => id,
    create: (src) => ({
      play: async () => {
        played.push(src);
        if (src.startsWith("blob:")) throw new Error("unavailable");
      },
      pause: () => played.push("paused"),
    }),
  });
  return {
    played,
    player,
    mute: () => {
      enabled = false;
    },
  };
}

test("notifications respect both the final gate and the selected event; preview is independent", async () => {
  const state = normalizeSoundLibrary({ choices: { failed: "silent", completed: "bell" } });
  const { player, played, mute } = fixture(async () => state);
  await player.notify("failed");
  assert.deepEqual(played, []);
  await player.notify("completed");
  const delayed = player.notify("plan_approval");
  mute();
  await delayed;
  assert.deepEqual(played, ["bell"]);
  await player.preview("pop", state, () => {});
  player.stopPreview();
  assert.deepEqual(played, ["bell", "paused", "pop", "paused"]);
});

test("out of order reads cannot interrupt a newer notification", async () => {
  const state = normalizeSoundLibrary(null);
  const pending = Promise.withResolvers<SoundLibrary>();
  let first = true;
  const { player, played } = fixture(() => {
    if (!first) return Promise.resolve(state);
    first = false;
    return pending.promise;
  });
  const delayed = player.notify("completed");
  await player.notify("failed");
  pending.resolve(state);
  await delayed;
  player.stopPreview();
  assert.deepEqual(played, [DEFAULT_SOUNDS.failed]);
});

test("a broken custom asset releases its URL and falls back to that event's sound", async () => {
  const id = "custom:abc";
  const state: SoundLibrary = {
    choices: { ...DEFAULT_SOUNDS, permission_request: id },
    imports: [{ id, name: "test", duration: 1, audio: new Blob(["test"]) }],
  };
  const { player, played } = fixture(async () => state);
  await player.notify("permission_request");
  assert.match(played[0]!, /^blob:/);
  await assert.rejects(fetch(played[0]!));
  assert.equal(played.at(-1), DEFAULT_SOUNDS.permission_request);
});

test("stopping a preview during startup is not a playback error", async () => {
  const started = Promise.withResolvers<void>();
  const state = normalizeSoundLibrary(null);
  let finished = 0;
  const player = new TaskSoundPlayer({
    read: async () => state,
    enabled: () => true,
    builtin: (id) => id,
    create: () => ({
      play: () => started.promise,
      pause: () => started.reject(new Error("paused")),
    }),
  });
  const result = player.preview("chime", state, () => {
    finished++;
  });
  player.stopPreview();
  assert.equal(await result, true);
  assert.equal(finished, 1);
});

test("unavailable storage and older untyped calls retain a playable built-in", async () => {
  const { player, played } = fixture(async () => {
    throw Error("storage");
  });
  await player.notify("failed");
  await player.notify();
  assert.deepEqual(played, ["fall", "paused", "pop"]);
});
