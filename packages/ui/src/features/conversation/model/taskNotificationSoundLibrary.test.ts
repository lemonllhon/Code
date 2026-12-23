import assert from "node:assert/strict";
import test from "node:test";
import {
  applySoundChange,
  DEFAULT_SOUNDS,
  normalizeSoundLibrary,
  prepareSound,
  SOUND_EVENTS,
  type SoundLibrary,
} from "./taskNotificationSoundLibrary.js";

test("every event has a distinct default, invalid or stale choices only reset their own event", () => {
  assert.equal(new Set(Object.values(DEFAULT_SOUNDS)).size, 6);
  assert.deepEqual(Object.keys(DEFAULT_SOUNDS), SOUND_EVENTS);
  const state = normalizeSoundLibrary({
    choices: { completed: "custom:missing", failed: "silent", interrupted: "not-a-tone" },
    imports: [{ id: "custom:missing", audio: "invalid" }],
  });
  assert.deepEqual(state, { choices: { ...DEFAULT_SOUNDS, failed: "silent" }, imports: [] });
});

test("content deduplication, independent assignments, reset and deletion stay consistent", async () => {
  const prepare = (text: string, name = "note.wav") =>
    prepareSound(new File([text], name, { type: "audio/wav" }), async () => 1.2);
  const first = await prepare("first");
  const second = await prepare("second");
  let state: SoundLibrary = normalizeSoundLibrary(null);
  for (const sound of [first, second, await prepare("first", "copy.wav")])
    state = applySoundChange(state, { type: "import", sound });
  assert.deepEqual(
    state.imports.map((s) => s.name),
    ["note.wav", "note (2).wav"],
  );
  assert.equal(await state.imports[0]!.audio.text(), "first");
  assert.ok(!(state.imports[0]!.audio instanceof File));
  for (const event of ["completed", "failed"] as const)
    state = applySoundChange(state, { type: "choose", event, id: first.id });
  state = applySoundChange(state, { type: "choose", event: "interrupted", id: "silent" });
  assert.deepEqual(applySoundChange(state, { type: "reset" }), {
    ...state,
    choices: DEFAULT_SOUNDS,
  });
  const deleted = applySoundChange(state, { type: "remove", id: first.id });
  assert.deepEqual(deleted.choices, { ...DEFAULT_SOUNDS, interrupted: "silent" });
  assert.deepEqual(
    deleted.imports.map((s) => s.id),
    [second.id],
  );
  assert.throws(() => applySoundChange(deleted, { type: "choose", event: "failed", id: first.id }));
});

test("empty, non-audio, oversized and undecodable files never reach the library", async () => {
  const prepare = (file: File, seconds = 1) => prepareSound(file, async () => seconds);
  await assert.rejects(prepare(new File([], "empty.wav")), /invalid/);
  await assert.rejects(prepare(new File(["x"], "not.svg")), /invalid/);
  await assert.rejects(prepare(new File([new Uint8Array(5242881)], "big.wav")), /tooLarge/);
  for (const seconds of [0, NaN, Infinity, 31])
    await assert.rejects(prepare(new File(["x"], "audio.ogg"), seconds), /tooLong|invalid/);
  await assert.rejects(
    prepareSound(new File(["x"], "audio.wav"), async () => {
      throw new Error("decode failure");
    }),
    /invalid/,
  );
});
