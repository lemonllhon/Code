import { z } from "zod";

const text = z.string().trim().min(1);
export const worktreePreparationRepairSchema = z.strictObject({
  bindingId: text,
  issueRevision: z.number().int().positive(),
  decisionId: text,
});
export const worktreeRecoverySchema = z.strictObject({
  version: z.literal(1),
  environmentStatus: z.enum([
    "notPrepared",
    "preparing",
    "needsDecision",
    "repairing",
    "verifying",
    "ready",
    "deferred",
  ]),
  issueRevision: z.number().int().nonnegative(),
  dependenciesUnverified: z.boolean().optional(),
  history: z
    .array(
      z.strictObject({
        issueRevision: z.number().int().positive(),
        decisionId: text,
        action: text,
        sessionId: text.optional(),
        outcome: z.enum(["replaced", "failed"]),
        at: text,
      }),
    )
    .max(32)
    .optional(),
  issue: z
    .strictObject({
      kind: z.enum(["checkout", "lockfile", "tools", "setup", "environment"]),
      message: z.string().max(8192),
    })
    .optional(),
  decision: z
    .strictObject({
      id: text,
      action: z.enum(["repair", "retry", "defer", "continueLocal"]),
      instructions: z.string().max(8192).optional(),
      setupCommands: z.array(text.max(8192)).max(64).optional(),
      sessionId: text.optional(),
      completed: z.boolean(),
    })
    .optional(),
});
export const worktreeResolvePreparationSchema = z
  .strictObject({
    workspacePath: text,
    workspaceIdentity: text.optional(),
    ...worktreePreparationRepairSchema.shape,
    expectedDecisionId: text.optional(),
    action: z.enum([
      "repair",
      "retry",
      "defer",
      "continueLocal",
      "verify",
      "claimRepair",
      "repairFailed",
    ]),
    instructions: z.string().trim().max(8192).optional(),
    setupCommands: z.array(text.max(8192)).max(64).optional(),
    repairSessionId: text.optional(),
  })
  .superRefine((request, context) => {
    if (["claimRepair", "verify"].includes(request.action) && !request.repairSessionId)
      context.addIssue({ code: "custom", message: "Repair session identity is required" });
    if (request.setupCommands && request.action !== "retry")
      context.addIssue({
        code: "custom",
        message: "Only an explicit retry may replace setup commands",
      });
  });
export type WorktreeResolvePreparation = z.infer<typeof worktreeResolvePreparationSchema>;
export type WorktreePreparationRepair = z.infer<typeof worktreePreparationRepairSchema>;
export const worktreePreparationCapabilitiesSchema = z.strictObject({ version: z.literal(1) });
export const worktreePreparationCapabilitiesParamsSchema = z.strictObject({
  workspacePath: text,
  workspaceIdentity: text.optional(),
});
export const worktreeClaimPreparationRepairSchema =
  worktreePreparationCapabilitiesParamsSchema.extend({
    ...worktreePreparationRepairSchema.shape,
    sessionId: text,
  });
export const worktreeSettlePreparationRepairSchema = worktreeClaimPreparationRepairSchema.extend({
  success: z.boolean(),
});
