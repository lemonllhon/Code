import { z } from "zod";

export const toolCallPresentDeliverableFileSchema = z
  .object({
    path: z.string().min(1).max(32_768),
    sizeBytes: z.number().int().nonnegative(),
    title: z.string().min(1).max(160).optional(),
    description: z.string().min(1).max(320).optional(),
    projectMemberId: z.string().min(1).max(256).optional(),
  })
  .strict();

/**
 * 与 CLI `@lcode/contracts` 的 `presentDeliverablesToolResultDisplayPayloadSchema` 严格镜像：
 * 两侧均为 `.strict()`，字段或长度上下界失配会导致整块 display 被协议层剥离。
 */
export const toolCallPresentDeliverablesDisplaySchema = z
  .object({
    kind: z.literal("present_deliverables"),
    files: z.array(toolCallPresentDeliverableFileSchema).min(1).max(8),
  })
  .strict();

export type ToolCallPresentDeliverablesDisplay = z.infer<
  typeof toolCallPresentDeliverablesDisplaySchema
>;
