import { z } from "zod";

/** 只传递公开档位和实际拒绝字段，原始请求与供应商错误体不进入快照。 */
export const reasoningFailureAttributionSchema = z.strictObject({
  requestedLevel: z.string().regex(/^[a-z0-9_.-]{1,64}$/iu),
  field: z.enum([
    "reasoning.effort",
    "reasoning_effort",
    "output_config.effort",
    "thinking.budget_tokens",
    "thinking.type",
    "thinkingConfig.thinkingLevel",
    "thinkingConfig.thinkingBudget",
  ]),
});
export type ReasoningFailureAttribution = z.infer<typeof reasoningFailureAttributionSchema>;
