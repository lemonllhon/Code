import type { TaskNotificationPayload } from "@lcode/shared";
import {
  DEFAULT_SOUNDS,
  isBuiltinSound,
  type BuiltinSound,
  type SoundId,
  type SoundLibrary,
} from "./taskNotificationSoundLibrary.js";

type Clip = Pick<HTMLAudioElement, "play" | "pause"> &
  Partial<Pick<HTMLAudioElement, "onended" | "onerror" | "ontimeupdate">>;
interface PlayerOptions {
  read(): Promise<SoundLibrary>;
  enabled(): boolean;
  builtin(id: BuiltinSound): string;
  create(src: string): Clip;
}

export class TaskSoundPlayer {
  private sequence = 0;
  private active?: { preview: boolean; stop(): void };
  constructor(private options: PlayerOptions) {}

  async notify(status?: TaskNotificationPayload["status"]): Promise<void> {
    if (!this.options.enabled()) return;
    const sequence = ++this.sequence;
    const event = status && status !== "feedback_update" ? status : undefined;
    const fallback = event ? DEFAULT_SOUNDS[event] : "pop";
    const library = event ? await this.options.read().catch(() => undefined) : undefined;
    const id = event && library ? library.choices[event] : fallback;
    // 声音库异步读取期间，用户可能已关闭声音或开始另一次试听。
    if (id === "silent" || sequence !== this.sequence || !this.options.enabled()) return;
    const played = await this.play(id, library);
    if (!played && !isBuiltinSound(id) && sequence === this.sequence && this.options.enabled())
      await this.play(fallback);
  }

  preview(id: SoundId, library: SoundLibrary, onEnd: () => void): Promise<boolean> {
    this.sequence++;
    return this.play(id, library, onEnd);
  }

  stopPreview(): void {
    if (this.active?.preview) this.active.stop();
  }

  private async play(id: SoundId, library?: SoundLibrary, onEnd?: () => void): Promise<boolean> {
    this.active?.stop();
    let url: string | undefined;
    let audio: Clip | undefined;
    let cancelled = false;
    const stop = () => {
      cancelled = true;
      release();
    };
    const release = () => {
      if (this.active?.stop !== stop) return;
      this.active = undefined;
      if (audio) {
        audio.onended = audio.onerror = audio.ontimeupdate = null;
        audio.pause();
      }
      if (url) URL.revokeObjectURL(url);
      onEnd?.();
    };
    this.active = { preview: !!onEnd, stop };
    try {
      const blob = library?.imports.find((entry) => entry.id === id)?.audio;
      if (blob) url = URL.createObjectURL(blob);
      const src = isBuiltinSound(id) ? this.options.builtin(id) : url;
      if (!src) {
        release();
        return false;
      }
      audio = this.options.create(src);
      audio.onended = audio.onerror = release;
      if (!onEnd)
        audio.ontimeupdate = () => {
          if (!this.options.enabled()) stop();
        };
      await audio.play();
      return true;
    } catch {
      // 播放限制或解码错误不影响原通知，也不能让旧请求清理掉新声音。
      // 用户在 play() 完成前停止会使 Promise 拒绝，此时不显示失败或回退播放。
      release();
      return cancelled;
    }
  }
}
