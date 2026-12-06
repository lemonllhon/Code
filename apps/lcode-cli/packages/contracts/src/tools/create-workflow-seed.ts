import { z } from "zod";
import {
  WORKFLOW_SEED_MAX_FILES,
  WORKFLOW_SEED_MAX_SUMMARY_CHARS,
} from "../interfaces/dynamic-workflow-run/seed-evidence.js";

/** 父会话交给工作流的有界只读调查种子入参（只读快照，不赋予编辑新鲜度）。 */
export const CreateWorkflowInvestigationSeedSchema = z
  .object({
    summary: z
      .string()
      .trim()
      .min(1)
      .max(WORKFLOW_SEED_MAX_SUMMARY_CHARS)
      .optional()
      .describe(
        "Concise summary of prior findings from the parent session or earlier subagents so workflow actors avoid re-discovering them.",
      ),
    files: z
      .array(
        z
          .object({
            file_path: z.string().trim().min(1),
            offset: z.number().int().positive().optional(),
            limit: z.number().int().positive().optional(),
            revisionId: z.string().trim().min(1).optional(),
          })
          .strict(),
      )
      .max(WORKFLOW_SEED_MAX_FILES)
      .optional()
      .describe(
        "Bounded references to files already read in the parent session. Resolved from existing in-memory read snapshots without extra disk reads.",
      ),
    include_subagent_evidence: z
      .boolean()
      .optional()
      .describe(
        "Include recent read-only file observations collected from prior subagents in this workspace (default true when investigation_seed is provided).",
      ),
  })
  .strict();

export type CreateWorkflowInvestigationSeed = z.infer<typeof CreateWorkflowInvestigationSeedSchema>;
