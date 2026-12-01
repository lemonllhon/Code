import { z } from "zod";

const nonEmptyString = z.string().min(1);

const lcodeSessionSubagentBaseSchema = z
  .object({
    childSessionId: nonEmptyString,
    agentId: nonEmptyString.optional(),
    toolCallId: nonEmptyString.optional(),
    subagentType: nonEmptyString,
    title: nonEmptyString,
    summary: z.string().optional(),
    startedAt: z.number().int().nonnegative().optional(),
    endedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export const lcodeSessionRunningSubagentSchema = lcodeSessionSubagentBaseSchema.extend({
  status: z.enum(["running", "waiting", "blocked"]),
});
export type LCodeSessionRunningSubagent = z.infer<typeof lcodeSessionRunningSubagentSchema>;

export const lcodeSessionEndedSubagentSchema = lcodeSessionSubagentBaseSchema.extend({
  status: z.enum(["success", "failed", "cancelled", "lost"]),
});
export type LCodeSessionEndedSubagent = z.infer<typeof lcodeSessionEndedSubagentSchema>;

export const lcodeSessionSubagentsResultSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    childSessionIds: z.array(nonEmptyString),
    /** Host 确认的父会话文件修改谱系，含 root；旧 Host 可缺失，不能用 UI actor ID 补齐。 */
    fileScopeSessionIds: z.array(nonEmptyString).optional(),
    /** 当请求 includeFilePaths=true 时，CLI 单次返回谱系内所有有效未回退文件修改路径。 */
    fileScopePaths: z.array(nonEmptyString).optional(),
    running: z.array(lcodeSessionRunningSubagentSchema),
    ended: z
      .object({
        total: z.number().int().nonnegative(),
        items: z.array(lcodeSessionEndedSubagentSchema),
        nextCursor: nonEmptyString.optional(),
      })
      .strict(),
  })
  .strict();
export type LCodeSessionSubagentsResult = z.infer<typeof lcodeSessionSubagentsResultSchema>;

export const lcodeSessionSubagentsParamsSchema = z
  .object({
    includeFileScope: z.boolean().optional(),
    fileScopeOnly: z.boolean().optional(),
    includeFilePaths: z.boolean().optional(),
    sessionId: nonEmptyString,
    endedCursor: nonEmptyString.optional(),
    endedLimit: z.number().int().positive().max(100).default(20),
  })
  .strict();
export type LCodeSessionSubagentsParams = z.infer<typeof lcodeSessionSubagentsParamsSchema>;
