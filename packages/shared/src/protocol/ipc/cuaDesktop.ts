import { z } from "zod";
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
export const hostCuaDesktopRequestSchema = z.strictObject({
  type: z.literal("cua-desktop-request"),
  requestId: z.uuid(),
  command: cuaDesktopCommandSchema,
});
export const hostCuaDesktopResultSchema = z.strictObject({
  type: z.literal("cua-desktop-result"),
  requestId: z.uuid(),
  ok: z.boolean(),
});
