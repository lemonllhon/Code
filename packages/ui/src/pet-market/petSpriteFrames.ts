export const petActions = [
  "idle",
  "runningRight",
  "runningLeft",
  "waving",
  "jumping",
  "failed",
  "waiting",
  "running",
  "review",
] as const;

export type PetAction = (typeof petActions)[number];

/**
 * 与 petSprite.css 完全对齐的 Codex Pets 逐帧停留时长（毫秒）。
 * 实时桌面宠物窗口使用离散定时器仅在帧边界推进 transform，避免 transparent + alwaysOnTop 窗口
 * 因 CSS infinite steps() 在 240Hz 屏上每秒唤醒合成器 240 次空耗 Renderer/GPU。
 */
export const PET_SPRITE_FRAME_DURATIONS_MS: Record<PetAction, readonly number[]> = {
  idle: [1680, 660, 660, 840, 840, 1920],
  runningRight: [120, 120, 120, 120, 120, 120, 120, 220],
  runningLeft: [120, 120, 120, 120, 120, 120, 120, 220],
  waving: [140, 140, 140, 280],
  jumping: [140, 140, 140, 140, 280],
  failed: [140, 140, 140, 140, 140, 140, 140, 240],
  waiting: [150, 150, 150, 150, 150, 260],
  running: [120, 120, 120, 120, 120, 220],
  review: [150, 150, 150, 150, 150, 280],
};

export function getPetSpriteFrameTransform(frameIndex: number): string {
  return `translate3d(-${frameIndex * 12.5}%, 0, 0)`;
}

export function getPetSpriteFrameDurationMs(action: PetAction, frameIndex: number): number {
  const schedule = PET_SPRITE_FRAME_DURATIONS_MS[action];
  const safeIndex = ((frameIndex % schedule.length) + schedule.length) % schedule.length;
  return schedule[safeIndex]!;
}

export function getNextPetSpriteFrameIndex(action: PetAction, currentIndex: number): number {
  const count = PET_SPRITE_FRAME_DURATIONS_MS[action].length;
  return (currentIndex + 1) % count;
}
