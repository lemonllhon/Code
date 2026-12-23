import type { TaskNotificationPayload } from "@lcode/shared";

export const SOUND_EVENTS = [
  "completed",
  "failed",
  "interrupted",
  "permission_request",
  "elicitation_request",
  "plan_approval",
] as const satisfies readonly TaskNotificationPayload["status"][];
export type SoundEvent = (typeof SOUND_EVENTS)[number];
export const BUILTIN_SOUNDS = ["pop", "chime", "fall", "knock", "bell", "ripple"] as const;
export type BuiltinSound = (typeof BUILTIN_SOUNDS)[number];
export type SoundId = BuiltinSound | "silent" | `custom:${string}`;
export const DEFAULT_SOUNDS = {
  completed: "chime",
  failed: "fall",
  interrupted: "pop",
  permission_request: "knock",
  elicitation_request: "bell",
  plan_approval: "ripple",
} as const satisfies Record<SoundEvent, BuiltinSound>;

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SECONDS = 30;
const AUDIO_TYPES = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["ogg", "audio/ogg"],
  ["m4a", "audio/mp4"],
  ["aac", "audio/aac"],
  ["flac", "audio/flac"],
]);
interface ImportedSound {
  id: `custom:${string}`;
  name: string;
  duration: number;
  audio: Blob;
}
export interface SoundLibrary {
  choices: Record<SoundEvent, SoundId>;
  imports: readonly ImportedSound[];
}
export type SoundChange =
  | { type: "choose"; event: SoundEvent; id: SoundId }
  | { type: "import"; sound: ImportedSound }
  | { type: "remove"; id: SoundId }
  | { type: "reset" };

export function isBuiltinSound(id: unknown): id is BuiltinSound {
  return BUILTIN_SOUNDS.some((sound) => sound === id);
}

function available(id: unknown, imports: readonly ImportedSound[]): id is SoundId {
  return id === "silent" || isBuiltinSound(id) || imports.some((entry) => entry.id === id);
}

function validSound(value: unknown): value is ImportedSound {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ImportedSound>;
  return (
    typeof entry.id === "string" &&
    /^custom:[a-f0-9]{64}$/u.test(entry.id) &&
    typeof entry.name === "string" &&
    entry.name.length > 0 &&
    typeof entry.duration === "number" &&
    entry.duration > 0 &&
    entry.duration <= MAX_SECONDS &&
    entry.audio instanceof Blob &&
    entry.audio.size > 0 &&
    entry.audio.size <= MAX_BYTES
  );
}

export function normalizeSoundLibrary(value: unknown): SoundLibrary {
  const state = value && typeof value === "object" ? (value as Partial<SoundLibrary>) : {};
  const imports = Array.isArray(state.imports) ? state.imports.filter(validSound) : [];
  const choices: SoundLibrary["choices"] = { ...DEFAULT_SOUNDS };
  for (const event of SOUND_EVENTS) {
    const id = state.choices?.[event];
    if (available(id, imports)) choices[event] = id;
  }
  return { choices, imports };
}

export function applySoundChange(state: SoundLibrary, change: SoundChange): SoundLibrary {
  switch (change.type) {
    case "choose":
      // 另一窗口可能刚删除此文件，必须在写事务内按最新库校验。
      if (!available(change.id, state.imports)) throw new Error("missing sound");
      return { ...state, choices: { ...state.choices, [change.event]: change.id } };
    case "reset":
      return { ...state, choices: { ...DEFAULT_SOUNDS } };
    case "remove":
      return normalizeSoundLibrary({
        choices: state.choices,
        imports: state.imports.filter((s) => s.id !== change.id),
      });
    case "import": {
      const { sound } = change;
      if (state.imports.some((s) => s.id === sound.id)) return state;
      const dot = sound.name.lastIndexOf(".");
      const names = new Set(state.imports.map((s) => s.name));
      let name = sound.name;
      for (let n = 2; names.has(name); n++)
        name = `${sound.name.slice(0, dot)} (${n})${sound.name.slice(dot)}`;
      return { ...state, imports: [...state.imports, { ...sound, name }] };
    }
  }
}

export class SoundImportError extends Error {
  constructor(readonly code: "invalid" | "tooLarge" | "tooLong") {
    super(code);
  }
}

async function inspectAudio(blob: Blob): Promise<number> {
  const audio = new Audio();
  const src = URL.createObjectURL(blob);
  try {
    return await new Promise<number>((resolve, reject) => {
      audio.preload = "auto";
      audio.onerror = () => reject(new SoundImportError("invalid"));
      audio.onloadedmetadata = () => {
        if (audio.duration > MAX_SECONDS) reject(new SoundImportError("tooLong"));
      };
      audio.oncanplay = () => resolve(audio.duration);
      audio.src = src;
    });
  } finally {
    audio.onerror = audio.onloadedmetadata = audio.oncanplay = null;
    audio.removeAttribute("src");
    audio.load();
    URL.revokeObjectURL(src);
  }
}

export async function prepareSound(file: File, inspect = inspectAudio): Promise<ImportedSound> {
  if (file.size > MAX_BYTES) throw new SoundImportError("tooLarge");
  const name = file.name.trim();
  const type = AUDIO_TYPES.get(name.slice(name.lastIndexOf(".") + 1).toLowerCase());
  if (!file.size || !name.includes(".") || !type) throw new SoundImportError("invalid");
  // 复制字节而非保留 File 对原路径的引用，外部文件移动或删除后仍可播放。
  const bytes = await file.arrayBuffer();
  const audio = new Blob([bytes], { type });
  const duration = await inspect(audio).catch((error: unknown) => {
    throw error instanceof SoundImportError ? error : new SoundImportError("invalid");
  });
  if (!(duration > 0) || !Number.isFinite(duration)) throw new SoundImportError("invalid");
  if (duration > MAX_SECONDS) throw new SoundImportError("tooLong");
  const digest = globalThis.crypto?.subtle
    ? new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    : (await import("@noble/hashes/sha2.js")).sha256(new Uint8Array(bytes));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id: `custom:${hash}`, name, duration, audio };
}
