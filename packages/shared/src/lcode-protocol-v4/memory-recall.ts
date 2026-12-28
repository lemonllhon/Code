import { z } from "zod";

export const MEMORY_RECALL_PROJECTION_MAX_ITEMS = 16;
export const MUTED_MEMORY_RECALL_MAX_ITEMS = 64;
export const MUTED_MEMORY_RECALL_SESSION_ENTRY_TYPE = "v4/muted_memory_recall";

export const memoryRecallItemSchema = z.object({
  filename: z.string().trim().min(1).max(512),
  title: z.string().trim().min(1).max(256),
  description: z.string().max(512).optional(),
  type: z.enum(["user", "feedback", "project", "reference"]).optional(),
  // 本轮是否选入模型上下文。旧版快照没有记录这一事实，不能把缺失值当成未注入。
  injected: z.boolean().optional(),
});
export type MemoryRecallItem = z.infer<typeof memoryRecallItemSchema>;

export const memoryRecallItemsSchema = z
  .array(memoryRecallItemSchema)
  .max(MEMORY_RECALL_PROJECTION_MAX_ITEMS);

export const mutedMemoryFilenamesSchema = z
  .array(z.string().trim().min(1).max(512))
  .max(MUTED_MEMORY_RECALL_MAX_ITEMS);

export const setMutedMemoryRecallPayloadSchema = z
  .object({
    filename: z
      .string()
      .trim()
      .min(1)
      .max(512)
      .refine((value) => normalizeMutedMemoryFilename(value) !== null, {
        message: "Invalid memory recall filename",
      }),
    muted: z.boolean(),
  })
  .strict();
export type SetMutedMemoryRecallPayload = z.infer<typeof setMutedMemoryRecallPayloadSchema>;

/**
 * 校验并归一化记忆文件名（相对 memoryRoot 的 POSIX 路径，拒绝空串、绝对路径、盘符与 `..` 越界段）。
 */
export function normalizeMutedMemoryFilename(raw: string): string | null {
  const normalized = raw.trim().replaceAll("\\", "/").replace(/^\.\//u, "");
  if (!normalized || normalized.length > 512) return null;
  if (normalized.startsWith("/") || /^[a-zA-Z]:/u.test(normalized)) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  return normalized;
}
