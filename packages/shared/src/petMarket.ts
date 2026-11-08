import { z } from "zod";

export const petDisplayModeSchema = z.enum(["all", "quick", "desktop", "off"]);
export type PetDisplayMode = z.infer<typeof petDisplayModeSchema>;
/** 仅会话位置已移除；旧持久化值在设置边界冷读迁移为 off，不点亮用户未选择的呈现位置。 */
export const petDisplayModeSettingSchema = z.preprocess(
  (value) => (value === "conversation" ? "off" : value),
  petDisplayModeSchema,
);
/** 显示策略只派生快捷对话与独立桌宠的呈现位置；全部模式交接，单位置模式不迁移。 */
export function petDisplaySurfaces(mode: PetDisplayMode, quickOpen: boolean) {
  return {
    quick: quickOpen && (mode === "quick" || mode === "all"),
    desktop: mode === "desktop" || (mode === "all" && !quickOpen),
  };
}

export const petIdSchema = z
  .string()
  .regex(
    /^(?:petdex:[a-z0-9][a-z0-9-]{0,99}|(?:codex-pets|codex):[a-zA-Z0-9][a-zA-Z0-9._-]{0,99})$/,
  );
export const petSearchSchema = z
  .object({
    query: z.string().trim().max(100).default(""),
    page: z.number().int().min(1).max(5000).default(1),
    refresh: z.boolean().default(false),
  })
  .strict();
export const petItemSchema = z.object({
  id: petIdSchema,
  name: z.string().min(1).max(160),
  author: z.string().max(160),
  kind: z.string().max(80),
  tags: z.array(z.string().max(80)).max(30).optional(),
  sourceUrl: z
    .string()
    .url()
    .refine((url) => {
      const parsed = new URL(url);
      return (
        ["https://petdex.dev", "https://codex-pets.net"].includes(parsed.origin) &&
        !parsed.username &&
        !parsed.password
      );
    })
    .optional(),
  version: z.union([z.literal(1), z.literal(2)]),
  description: z.string().max(4000).optional(),
  license: z.string().max(500).optional(),
});
export const petPageSchema = z.object({
  items: z.array(petItemSchema).max(12),
  page: z.number().int().positive(),
  total: z.number().int().nonnegative(),
});
export const petImageSchema = z
  .object({
    bytes: z
      .instanceof(Uint8Array)
      .refine((bytes) => bytes.byteLength > 0 && bytes.byteLength <= 16 * 1024 * 1024),
    mime: z.enum(["image/png", "image/webp"]),
    width: z.number().int().min(128).max(4096),
    height: z.number().int().min(144).max(4096),
    version: z.union([z.literal(1), z.literal(2)]),
    item: petItemSchema.optional(),
  })
  .refine(
    (image) => image.width % 8 === 0 && image.height % (image.version === 2 ? 11 : 9) === 0,
    "Unsupported pet grid",
  );
export const petImageRequestSchema = z
  .object({ id: petIdSchema, installed: z.boolean().default(false) })
  .strict();
export const petInstalledSchema = petItemSchema.extend({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  installedAt: z.string().datetime(),
});
export const petLibrarySchema = z
  .object({ items: z.array(petInstalledSchema).max(100), activeId: petIdSchema.nullable() })
  .refine(
    (library) => new Set(library.items.map((pet) => pet.id)).size === library.items.length,
    "Duplicate installed pet",
  )
  .refine(
    (library) =>
      library.activeId === null || library.items.some((pet) => pet.id === library.activeId),
    "Active pet is not installed",
  );
export const petLibraryCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z.object({ action: z.literal("install"), id: petIdSchema }).strict(),
  z.object({ action: z.literal("select"), id: petIdSchema.nullable() }).strict(),
  z.object({ action: z.literal("remove"), id: petIdSchema }).strict(),
]);
export type PetMarketItem = z.infer<typeof petItemSchema>;
export type PetMarketPage = z.infer<typeof petPageSchema>;
export type PetMarketSearch = z.input<typeof petSearchSchema>;
export type PetImage = z.infer<typeof petImageSchema>;
export type PetImageRequest = z.input<typeof petImageRequestSchema>;
export type PetLibrary = z.infer<typeof petLibrarySchema>;
export type PetLibraryCommand = z.infer<typeof petLibraryCommandSchema>;
