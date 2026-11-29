import { z } from "zod";
import {
  STARTUP_ANIMATION_PRESETS,
  startupAnimationSettingsSchema,
  type StartupAnimationSettings,
} from "./startupAnimation.js";
import { startupSceneSchema, type StartupSceneSettings } from "./startupScene.js";

// 场景写入契约独立加载，避免校验器被读设置的 OAuth Worker 带入。
const preset = z.enum(STARTUP_ANIMATION_PRESETS);
const startupAnimationUpdateSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("preferences"),
    preset: preset.optional(),
    mode: z.enum(["simple", "cinematic", "off"]).optional(),
    volume: z.number().finite().min(0).max(1).optional(),
  }),
  z.strictObject({
    type: z.literal("saveScene"),
    preset,
    scene: startupSceneSchema,
    expectedScene: startupSceneSchema.nullable(),
  }),
  z.strictObject({ type: z.literal("restoreBaili"), expectedScene: startupSceneSchema.nullable() }),
]);
export type StartupAnimationUpdate = z.infer<typeof startupAnimationUpdateSchema>;
export type StartupAnimationUpdateResult =
  | { status: "applied"; settings: StartupAnimationSettings }
  | { status: "conflict"; currentScene: StartupSceneSettings | null };

export function applyStartupAnimationUpdate(
  current: StartupAnimationSettings | undefined,
  request: StartupAnimationUpdate,
): StartupAnimationUpdateResult {
  const settings = current ?? startupAnimationSettingsSchema.parse({});
  const update = startupAnimationUpdateSchema.parse(request);
  if (update.type === "preferences") {
    const { mode = settings.mode, preset = settings.preset, volume = settings.volume } = update;
    return { status: "applied", settings: { ...settings, mode, preset, volume } };
  }
  const preset = update.type === "saveScene" ? update.preset : "baili";
  const scenes = { ...settings.scenes };
  const currentScene = scenes[preset] ?? null;
  // 草稿可能已过期。通过同一 schema 固定默认值和字段顺序，只比较目标预设。
  if (
    JSON.stringify(currentScene && startupSceneSchema.parse(currentScene)) !==
    JSON.stringify(update.expectedScene)
  ) {
    return { status: "conflict", currentScene };
  }
  if (update.type === "saveScene") scenes[preset] = update.scene;
  else delete scenes.baili;
  return { status: "applied", settings: { ...settings, scenes } };
}
