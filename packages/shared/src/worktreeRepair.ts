import { z } from "zod";
import { worktreePreparationRepairSchema } from "./worktreeRecovery.js";

const text = z.string().trim().min(1);
export const worktreeRepairScopeSchema = z.strictObject({
  operationId: text,
  parentSessionId: text,
});
export const worktreePreparationRepairScopeSchema = worktreePreparationRepairSchema.extend({
  kind: z.literal("preparation"),
  originWorkspacePath: text,
  originWorkspaceIdentity: text.optional(),
});
export type WorktreePreparationRepairScope = z.infer<typeof worktreePreparationRepairScopeSchema>;
export const worktreePrepareRepairParamsSchema = z.strictObject({
  workspacePath: text,
  workspaceIdentity: text.optional(),
  requestId: text,
  parentSessionId: text,
  operationId: text,
});
export const worktreeIntegrationRepairResultSchema = z.strictObject({
  operationId: text,
  parentSessionId: text,
  bindingId: text,
  workspacePath: text,
  sourceHead: text,
  targetHead: text,
  conflictPaths: z.array(text),
});
export const worktreePrepareRepairResultSchema = z.union([
  worktreeIntegrationRepairResultSchema,
  worktreePreparationRepairScopeSchema.extend({
    operationId: text,
    parentSessionId: text,
    workspacePath: text,
    workspaceIdentity: text.optional(),
    sourceHead: text,
    targetHead: text,
    conflictPaths: z.array(text),
  }),
]);
export const worktreeCompleteRepairParamsSchema = worktreePrepareRepairParamsSchema;
export const worktreeCompleteRepairResultSchema = z.strictObject({
  operationId: text,
  status: text,
  candidateHead: text.optional(),
});
export type WorktreeRepairScope = z.infer<typeof worktreeRepairScopeSchema>;
export type WorktreeRepairContext = z.infer<typeof worktreePrepareRepairResultSchema>;
