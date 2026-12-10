import { z } from "zod";

/** 透明桌宠画布同时容纳任务气泡与身体，Main 几何和 Renderer 使用同一基准。 */
export const DESKTOP_PET_WINDOW_SIZE = { width: 280, height: 320 } as const;

const id = z.string().uuid();
export type QuickConversationWindowKind = "chat" | "pet";
const kind = z.enum(["chat", "pet"]).default("chat");
export const quickConversationTargetSchema = z
  .object({ id, available: z.boolean(), petWindowId: id.optional() })
  .strict();
export type QuickConversationTarget = z.infer<typeof quickConversationTargetSchema>;
const petInputRegionSchema = z
  .object({
    x: z.number().finite().min(0).max(4096),
    y: z.number().finite().min(0).max(4096),
    width: z.number().finite().positive().max(4096),
    height: z.number().finite().positive().max(4096),
  })
  .strict();
export const desktopPetInputRegionsSchema = z
  .object({
    regions: z.array(petInputRegionSchema).max(256),
    pointerInside: z.boolean(),
  })
  .strict();
export type DesktopPetInputRegions = z.infer<typeof desktopPetInputRegionsSchema>;
export const quickConversationWindowControlSchema = z.discriminatedUnion("action", [
  desktopPetInputRegionsSchema
    .extend({ id, targetId: id, kind: z.literal("pet"), action: z.literal("input-regions") })
    .strict(),
  z.object({ id, kind, action: z.enum(["show", "hide", "dispose"]) }).strict(),
  z
    .object({ id, kind, action: z.literal("focus-owner"), targetId: id.optional() })
    .strict()
    .refine((input) => (input.kind === "pet") === (input.targetId !== undefined)),
  z.object({ id, kind, action: z.literal("topmost"), value: z.boolean() }).strict(),
  z
    .object({
      id,
      targetId: id,
      kind: z.literal("pet"),
      action: z.literal("move"),
      x: z.number().int().min(-1000000).max(1000000),
      y: z.number().int().min(-1000000).max(1000000),
    })
    .strict(),
  z
    .object({
      id,
      targetId: id,
      kind: z.literal("pet"),
      action: z.literal("menu"),
      locale: z.enum(["zh-CN", "en-US"]).default("en-US"),
    })
    .strict(),
]);
export type QuickConversationWindowControl = z.input<typeof quickConversationWindowControlSchema>;
export interface QuickConversationTargetRegistration {
  ready: Promise<void>;
  dispose(): Promise<void>;
}
export interface QuickConversationWindowState {
  alwaysOnTop: boolean;
  shortcutRegistered: boolean;
  shortcuts: string[];
  petScale?: number;
  menuAction?: "manage" | "hide";
}
export interface DesktopPetWindowInteraction {
  document: object;
  focusOwner(): Promise<QuickConversationWindowState>;
  moveTo(x: number, y: number): Promise<QuickConversationWindowState>;
  setInputRegions(input: DesktopPetInputRegions): Promise<QuickConversationWindowState>;
  showMenu(): Promise<QuickConversationWindowState>;
}
export interface QuickConversationWindowHandle {
  document: object;
  show(): Promise<QuickConversationWindowState>;
  hide(): Promise<QuickConversationWindowState>;
  dispose(): Promise<QuickConversationWindowState>;
  setAlwaysOnTop(value: boolean): Promise<QuickConversationWindowState>;
  focusOwner(): Promise<QuickConversationWindowState>;
  /** 桌宠窗口稳定存活，互动 handle 只携带取得时的可编辑目标。 */
  bindPetTarget?(targetId: string): DesktopPetWindowInteraction;
  onCloseRequested(handler: () => void): () => void;
}
