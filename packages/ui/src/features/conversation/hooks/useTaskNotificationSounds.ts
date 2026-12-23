import { useCallback, useEffect, useRef, useState } from "react";
import {
  normalizeSoundLibrary,
  prepareSound,
  SoundImportError,
  type SoundChange,
  type SoundEvent,
  type SoundId,
} from "../model/taskNotificationSoundLibrary.js";
import { taskSoundPlayer } from "../model/taskNotificationSound.js";
import {
  changeSoundLibrary,
  readSoundLibrary,
  subscribeSoundLibrary,
} from "../model/taskNotificationSoundStorage.js";

export {
  BUILTIN_SOUNDS,
  DEFAULT_SOUNDS,
  SOUND_EVENTS,
  type SoundEvent,
  type SoundId,
} from "../model/taskNotificationSoundLibrary.js";

type SoundError = SoundImportError["code"] | "storage" | "playback";

export function useTaskNotificationSounds() {
  const [library, setLibrary] = useState(() => normalizeSoundLibrary(null));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SoundError | null>(null);
  const [playing, setPlaying] = useState<SoundId | null>(null);
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const current = ++generation.current;
    try {
      const value = await readSoundLibrary();
      if (current === generation.current) {
        setLibrary(value);
        setError((previous) => (previous === "storage" ? null : previous));
      }
    } catch {
      if (current === generation.current) setError("storage");
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeSoundLibrary(() => void reload());
    void reload();
    return () => {
      ++generation.current;
      unsubscribe();
      taskSoundPlayer.stopPreview();
    };
  }, [reload]);

  useEffect(() => {
    // 另一窗口删除音效或替换最后一个内置音映射后，当前面板已没有对应的停止按钮。
    if (
      playing &&
      !library.imports.some(({ id }) => id === playing) &&
      !Object.values(library.choices).includes(playing)
    )
      taskSoundPlayer.stopPreview();
  }, [library, playing]);

  async function update(change: SoundChange | Promise<SoundChange>) {
    taskSoundPlayer.stopPreview();
    setBusy(true);
    setError(null);
    try {
      const command = await change;
      const value = await changeSoundLibrary(command);
      ++generation.current;
      setLibrary(value);
      return command;
    } catch (cause) {
      setError(cause instanceof SoundImportError ? cause.code : "storage");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function preview(id: SoundId) {
    setError(null);
    if (id === playing || id === "silent") {
      taskSoundPlayer.stopPreview();
      return true;
    }
    taskSoundPlayer.stopPreview();
    setPlaying(id);
    const ok = await taskSoundPlayer.preview(id, library, () => setPlaying(null));
    if (!ok) setError("playback");
    return ok;
  }

  return {
    choices: library.choices,
    imports: library.imports.map(({ id, name, duration }) => ({ id, name, duration })),
    loading,
    busy,
    error,
    playing,
    reload,
    preview,
    stop: () => taskSoundPlayer.stopPreview(),
    async importSound(file: File) {
      const command = await update(
        prepareSound(file).then((sound) => ({ type: "import" as const, sound })),
      );
      return command?.type === "import" ? command.sound.id : null;
    },
    choose: async (event: SoundEvent, id: SoundId) =>
      !!(await update({ type: "choose", event, id })),
    reset: async () => !!(await update({ type: "reset" })),
    remove: async (id: SoundId) => !!(await update({ type: "remove", id })),
  };
}
