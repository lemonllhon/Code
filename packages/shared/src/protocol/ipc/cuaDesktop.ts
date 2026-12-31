import { z } from "zod";
import { desktopAssistantOverlayEventPayloadSchema } from "../../domains/desktop-assistant/bridgeP2Schemas.js";
const nonEmptyStringSchema = z.string().trim().min(1);
export const hostCuaPipFocusChangedMessageSchema = z
  .object({
    type: z.literal("cua-pip-focus-changed"),
    event: z
      .object({
        kind: z.literal("focus-changed"),
        revision: z.number().int().nonnegative().safe(),
        sourceWindowId: nonEmptyStringSchema.max(255),
        sessionId: nonEmptyStringSchema.max(255).nullable(),
      })
      .strict(),
  })
  .strict();

// 仅限受管 Local Host 和 Main 的私有控制消息，不进入 Renderer 或远程广播。
const owner = { sessionId: z.string().min(1).max(255), turnId: z.string().min(1).max(255) };
const lease = { ...owner, leaseId: z.uuid() };
export const cuaDesktopCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("preview"),
    ...owner,
    data: z
      .string()
      .min(1)
      .max(12 * 1024 * 1024),
  }),
  z.strictObject({ kind: z.literal("hide") }),
  z.strictObject({ kind: z.literal("reset") }),
  z.strictObject({
    kind: z.literal("prepare"),
    ...lease,
    text: z
      .string()
      .min(1)
      .max(256 * 1024),
    format: z.enum(["md", "html"]),
  }),
  z.strictObject({ kind: z.literal("verify"), ...lease }),
  z.strictObject({ kind: z.literal("release"), ...lease }),
]);
export type CuaDesktopCommand = z.infer<typeof cuaDesktopCommandSchema>;
// 仅允许 Local Host 直接发起。不要把测试窗口加入 Helper 的反向命令白名单。
const inputTestSchema = z.strictObject({
  kind: z.literal("input-test"),
  testId: z.uuid(),
  step: z.enum(["open", "ready", "pointer", "text", "paste", "down", "up", "close"]),
  locale: z.enum(["zh-CN", "en-US"]),
  canPaste: z.boolean(),
});
export type CuaInputTestCommand = z.infer<typeof inputTestSchema>;
export const CUA_DIAGNOSTIC_TEXT = "你好\nLCode";
export const CUA_DIAGNOSTIC_PASTE = "LCode";
export const hostCuaDesktopRequestSchema = z.strictObject({
  type: z.literal("cua-desktop-request"),
  requestId: z.uuid(),
  command: z.union([cuaDesktopCommandSchema, inputTestSchema]),
});
export const hostCuaDesktopResultSchema = z.strictObject({
  type: z.literal("cua-desktop-result"),
  requestId: z.uuid(),
  ok: z.boolean(),
  pasteAllowed: z.boolean().optional(),
});

export const hostCuaOverlayEventResponseSchema = z
  .object({
    type: z.literal("cua-overlay-event"),
    sessionId: nonEmptyStringSchema,
    workspacePath: nonEmptyStringSchema,
    workspaceIdentity: nonEmptyStringSchema.optional(),
    event: desktopAssistantOverlayEventPayloadSchema,
  })
  .strict();

export type HostCuaOverlayEventResponse = z.infer<typeof hostCuaOverlayEventResponseSchema>;
