import { z } from "zod";

export const CREATE_WORKFLOW_LANE_MAX_OPTION_CHARS = 64;
export const CREATE_WORKFLOW_LANE_MAX_META_CHARS = 128;

export const CreateWorkflowLaneScriptModelSchema = z
  .object({
    providerId: z.string().min(1).max(CREATE_WORKFLOW_LANE_MAX_META_CHARS),
    modelId: z.string().min(1).max(CREATE_WORKFLOW_LANE_MAX_META_CHARS),
    reasoningLevel: z.string().min(1).max(CREATE_WORKFLOW_LANE_MAX_OPTION_CHARS).optional(),
    speed: z.string().min(1).max(CREATE_WORKFLOW_LANE_MAX_OPTION_CHARS).optional(),
  })
  .strict();

export type CreateWorkflowLaneScriptModel = z.infer<typeof CreateWorkflowLaneScriptModelSchema>;

export const createWorkflowLanePersonaFields = {
  profile: z.string().min(1).max(CREATE_WORKFLOW_LANE_MAX_META_CHARS).optional(),
  role: z.enum(["implement", "review", "investigate", "plan", "summarize"]).optional(),
  readOnly: z.boolean().optional(),
  scriptModel: CreateWorkflowLaneScriptModelSchema.optional(),
} as const;
