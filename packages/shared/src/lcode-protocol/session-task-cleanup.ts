import { z } from "zod";

const nonEmptyString = z.string().trim().min(1);

/** 单任务永久物理删除维护；无 sessionIds 时查询该顶层任务及内部隐藏子会话集合，提交时携带冻结集合事务删除。 */
export const lcodeSessionTaskCleanupParamsSchema = z
  .strictObject({
    workspacePath: nonEmptyString,
    workspaceIdentity: nonEmptyString.optional(),
    rootSessionId: nonEmptyString,
    sessionIds: z.array(nonEmptyString).optional(),
    includeMessageCount: z.literal(true).optional(),
  })
  .refine((value) => !value.includeMessageCount || value.sessionIds === undefined);
export type LCodeSessionTaskCleanupParams = z.infer<typeof lcodeSessionTaskCleanupParamsSchema>;
export const lcodeSessionTaskCleanupResultSchema = z.strictObject({
  sessionIds: z.array(nonEmptyString),
  messageCount: z.number().int().nonnegative().optional(),
});
export type LCodeSessionTaskCleanupResult = z.infer<typeof lcodeSessionTaskCleanupResultSchema>;
const taskCleanupRefusalCode = z.enum(["TASK_CLEANUP_BUSY", "TASK_CLEANUP_SCOPE_CHANGED"]);
export type LCodeSessionTaskCleanupRefusalCode = z.infer<typeof taskCleanupRefusalCode>;
export const lcodeSessionTaskCleanupRefusalSchema = z.object({ code: taskCleanupRefusalCode });
