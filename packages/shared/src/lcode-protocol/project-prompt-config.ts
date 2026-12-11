import { z } from "zod";

const target = z.enum(["prompt", "binding", "projectSettings", "combinationRule", "personalRule"]);
const revision = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0);
const fields = z.record(z.string(), z.unknown());
const inspect = z.strictObject({ action: z.literal("inspect"), target: target.optional() });
const apply = z.strictObject({
  action: z.literal("apply"),
  target,
  expectedRevision: revision,
  changes: fields.refine((value) => Object.keys(value).length > 0, "Specify at least one change"),
});

export const lcodeProjectPromptConfigInputSchema = z.discriminatedUnion("action", [inspect, apply]);
export type LCodeProjectPromptConfigInput = z.infer<typeof lcodeProjectPromptConfigInputSchema>;

const session = { sessionId: z.string().trim().min(1) };
export const lcodeProjectPromptConfigParamsSchema = z.discriminatedUnion("action", [
  inspect.extend(session),
  apply.extend(session),
]);
export type LCodeProjectPromptConfigParams = z.infer<typeof lcodeProjectPromptConfigParamsSchema>;

export const lcodeProjectPromptConfigResultSchema = z.strictObject({ revision, snapshot: fields });
export type LCodeProjectPromptConfigResult = z.infer<typeof lcodeProjectPromptConfigResultSchema>;
