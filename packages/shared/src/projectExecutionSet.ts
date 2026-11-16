import { replaceRemoteWorkspaceIdentityPath } from "./remote-workspace-identity.js";
import { z } from "zod";
import { projectContextSnapshotSchema } from "./projectContext.js";
import { worktreeBranchNameSchema, worktreeBranchNamesSchema } from "./worktreeCreation.js";
const text = z.string().trim().min(1).max(32768);
const id = z.string().regex(/^[a-f0-9]{32}$/);
export const executionSetScopeSchema = z.strictObject({
  workspacePath: text,
  workspaceIdentity: text.optional(),
});
export const executionSetRefSchema = z.strictObject({
  executionSetId: id,
  projectId: text,
  origin: executionSetScopeSchema,
  bindings: z
    .array(
      z.strictObject({
        repositoryId: id,
        bindingId: id,
        workspacePath: text,
        workspaceIdentity: text.optional(),
      }),
    )
    .min(1)
    .max(20),
});
export type ExecutionSetRef = z.infer<typeof executionSetRefSchema>;
export const executionSetRepositorySchema = z.strictObject({
  id,
  repositoryRoot: text,
  commonDirectory: text,
  baseRef: text,
  branchName: worktreeBranchNameSchema.optional(),
  memberIds: z.array(text).min(1).max(20),
  status: z.enum(["planned", "preparing", "ready", "failed", "archived"]),
  bindingId: id.optional(),
  checkoutCreated: z.boolean().optional(),
  environmentStatus: z
    .enum([
      "notPrepared",
      "preparing",
      "needsDecision",
      "repairing",
      "verifying",
      "ready",
      "deferred",
    ])
    .optional(),
  error: z.string().max(65536).optional(),
});
export const executionSetSnapshotSchema = z.strictObject({
  version: z.literal(1),
  recoveryVersion: z.literal(1).optional(),
  id,
  name: z.string().trim().min(1).max(120),
  revision: z.number().int().nonnegative(),
  requestId: text,
  fingerprint: text,
  preparationName: z.string().trim().min(1).max(120),
  origin: executionSetScopeSchema,
  projectContext: projectContextSnapshotSchema,
  status: z.enum([
    "preflighting",
    "preparing",
    "ready",
    "failed",
    "archiving",
    "archived",
    "restoring",
  ]),
  repositories: z.array(executionSetRepositorySchema).max(20),
  error: z.string().max(65536).optional(),
  sessions: z
    .array(
      z.strictObject({
        sessionId: text,
        operationId: text,
        status: z.enum(["attaching", "attached", "released"]),
      }),
    )
    .max(10000),
  archiveOperationId: text.optional(),
  archiveIgnoredAcknowledged: z.boolean().optional(),
  archiveSessionIds: z.array(text).max(10000).optional(),
  archiveStopReceipt: z.strictObject({ operationId: text, sessionIds: z.array(text) }).optional(),
  restoreOperationId: text.optional(),
  baseRefs: z.record(z.string(), text).optional(),
  branchNames: worktreeBranchNamesSchema.optional(),
  preflightFailure: z.strictObject({ memberId: text, sourcePath: text, error: text }).optional(),
  preflightFailures: z
    .array(z.strictObject({ memberId: text, sourcePath: text, error: text }))
    .max(20)
    .optional(),
  forkSource: executionSetRefSchema.optional(),
  metadataOperation: z.strictObject({ operationId: text, name: text }).optional(),
  createdAt: text,
  updatedAt: text,
});
export type ExecutionSetSnapshot = z.infer<typeof executionSetSnapshotSchema>;
export const executionSetPrepareRequestSchema = z
  .strictObject({
    operationId: text,
    recoveryVersion: z.literal(1).optional(),
    name: z.string().trim().min(1).max(120),
    projectContext: projectContextSnapshotSchema,
    baseRefs: z.record(z.string(), text).optional(),
    branchNames: worktreeBranchNamesSchema.optional(),
    forkSource: executionSetRefSchema.optional(),
  })
  .superRefine((request, context) => {
    const environment = (identity?: string) =>
      identity ? replaceRemoteWorkspaceIdentityPath(identity, "/") : "local";
    if (
      request.projectContext.members.some(
        (member) =>
          environment(member.workspaceIdentity) !==
          environment(request.projectContext.origin.workspaceIdentity),
      )
    )
      context.addIssue({
        code: "custom",
        message:
          "Mixed device projects execute directly in source folders; a worktree execution set cannot span devices",
      });
  });
export type ExecutionSetPrepareRequest = z.infer<typeof executionSetPrepareRequestSchema>;
export const executionSetPrepareExecutionParamsSchema = executionSetScopeSchema.extend({
  recoveryVersion: z.literal(1).optional(),
  requestId: text,
  sessionId: text,
  name: text.max(120),
  projectContext: projectContextSnapshotSchema.optional(),
  executionSetId: id.optional(),
  baseRefs: z.record(z.string(), text).optional(),
  branchNames: worktreeBranchNamesSchema.optional(),
  forkSource: z.strictObject({ executionSetId: id, sessionId: text }).optional(),
});
export const executionSetResolveExecutionParamsSchema = executionSetScopeSchema.extend({
  executionSetId: id,
  sessionId: text,
});
export const executionSetExecutionResultSchema = z.strictObject({
  reference: executionSetRefSchema,
  context: projectContextSnapshotSchema,
});
