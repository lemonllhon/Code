import { replaceRemoteWorkspaceIdentityPath } from "./remote-workspace-identity.js";
import { z } from "zod";
import { projectContextSnapshotSchema } from "./projectContext.js";
import { projectMemberWorktreeChoiceSchema } from "./projectDefinitions.js";
import { worktreeBranchNameSchema, worktreeBranchNamesSchema } from "./worktreeCreation.js";
const text = z.string().trim().min(1).max(32768);
const id = z.string().regex(/^[a-f0-9]{32}$/);
// 活动成员仍受项目上限约束。重新绑定同一成员也需要保留旧绑定，供冻结输入与冷恢复核验。
export const MAX_EXECUTION_SET_BINDING_HISTORY = 200;
export const executionSetRecoveryFaultSchema = z.strictObject({
  reasonCode: z.literal("guard.worktreeRecoveryRequired"),
  message: z.string().min(1).max(4096),
  missingSessionAttachment: z.literal(true).optional(),
});
export const executionSetScopeSchema = z.strictObject({
  workspacePath: text,
  workspaceIdentity: text.optional(),
});
/** 单成员复用的持久 owner 引用，不授予整组执行范围。 */
export const executionSetMemberRefSchema = z.strictObject({ executionSetId: id, repositoryId: id });
export type ExecutionSetMemberRef = z.infer<typeof executionSetMemberRefSchema>;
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
    .max(MAX_EXECUTION_SET_BINDING_HISTORY),
});
export type ExecutionSetRef = z.infer<typeof executionSetRefSchema>;

export const sessionPreviewMemberSchema = executionSetScopeSchema.extend({
  memberId: text,
  repositoryId: id,
  bindingId: id,
  sourcePath: text,
  active: z.boolean(),
});
export type SessionPreviewMember = z.infer<typeof sessionPreviewMemberSchema>;

export const sessionPreviewScopeSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("ready"),
    revision: z.number().int().nonnegative(),
    execution: executionSetScopeSchema,
    members: z.array(sessionPreviewMemberSchema).max(MAX_EXECUTION_SET_BINDING_HISTORY * 20),
  }),
  z.strictObject({
    status: z.enum(["unattached", "referenceMismatch", "unavailable"]),
    member: text.optional(),
  }),
]);
export type SessionPreviewScope = z.infer<typeof sessionPreviewScopeSchema>;
/** 扩展只可追加 binding；历史会话引用不能授权替换路径或跨项目/设备访问。 */
export function isExecutionSetReferenceExtension(
  previous: ExecutionSetRef,
  current: ExecutionSetRef,
) {
  const key = (scope: { workspacePath: string; workspaceIdentity?: string }) =>
    scope.workspaceIdentity?.trim() || scope.workspacePath;
  return (
    previous.executionSetId === current.executionSetId &&
    previous.projectId === current.projectId &&
    previous.origin.workspacePath === current.origin.workspacePath &&
    key(previous.origin) === key(current.origin) &&
    previous.bindings.length > 0 &&
    new Set(previous.bindings.map((binding) => binding.repositoryId)).size ===
      previous.bindings.length &&
    previous.bindings.every((binding) =>
      current.bindings.some(
        (next) =>
          binding.repositoryId === next.repositoryId &&
          binding.bindingId === next.bindingId &&
          binding.workspacePath === next.workspacePath &&
          key(binding) === key(next),
      ),
    )
  );
}
export const executionSetRepositorySchema = z.strictObject({
  id,
  repositoryRoot: text,
  commonDirectory: text,
  baseRef: text,
  branchName: worktreeBranchNameSchema.optional(),
  memberIds: z.array(text).min(1).max(20),
  status: z.enum(["planned", "preparing", "ready", "failed", "archived"]),
  bindingId: id.optional(),
  worktreeChoice: projectMemberWorktreeChoiceSchema.optional(),
  reuseSourcePath: text.optional(),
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
export const executionSetSnapshotSchema = z
  .strictObject({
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
    repositories: z.array(executionSetRepositorySchema).max(MAX_EXECUTION_SET_BINDING_HISTORY),
    activeMemberIds: z.array(text).min(1).max(20).optional(),
    projectUpdate: z
      .strictObject({
        projectContext: projectContextSnapshotSchema,
        repositories: z.array(executionSetRepositorySchema).max(20),
        status: z.enum(["preflighting", "preparing", "ready", "failed"]),
        error: z.string().max(65536).optional(),
        preflightFailure: z
          .strictObject({ memberId: text, sourcePath: text, error: text })
          .optional(),
        preflightFailures: z
          .array(z.strictObject({ memberId: text, sourcePath: text, error: text }))
          .max(20)
          .optional(),
      })
      .optional(),
    error: z.string().max(65536).optional(),
    sessions: z
      .array(
        z.strictObject({
          sessionId: text,
          operationId: text,
          status: z.enum(["attaching", "attached", "released"]),
          memberBindingId: id.optional(),
          memberScope: executionSetScopeSchema.optional(),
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
    deletedAt: text.optional(),
    deletion: z
      .strictObject({
        operationId: text,
        expectedRevision: z.number().int().nonnegative(),
        stopped: z.literal(true).optional(),
      })
      .optional(),
  })
  .superRefine((snapshot, context) => {
    if (
      snapshot.deletedAt &&
      (snapshot.status !== "archived" ||
        snapshot.repositories.length ||
        snapshot.projectUpdate ||
        snapshot.sessions.length ||
        snapshot.archiveSessionIds?.length)
    )
      context.addIssue({
        code: "custom",
        path: ["deletedAt"],
        message: "Only empty archived execution sets may have a deletion tombstone",
      });
    if (
      snapshot.activeMemberIds &&
      (new Set(snapshot.activeMemberIds).size !== snapshot.activeMemberIds.length ||
        snapshot.activeMemberIds.some(
          (id) => !snapshot.projectContext.members.some((member) => member.memberId === id),
        ))
    )
      context.addIssue({
        code: "custom",
        path: ["activeMemberIds"],
        message: "Active members must uniquely reference the execution set's historical members",
      });
  });
export type ExecutionSetSnapshot = z.infer<typeof executionSetSnapshotSchema>;
/** 已发布资源与新增候选的联合视图；候选存在不代表可执行范围已经扩大。 */
export function executionSetRepositoryPlans(snapshot: ExecutionSetSnapshot) {
  const active =
    snapshot.activeMemberIds ?? snapshot.projectContext.members.map((member) => member.memberId);
  return executionSetResourcePlans(snapshot).filter((repository) =>
    repository.memberIds.some(
      (id) =>
        (active.includes(id) &&
          snapshot.projectContext.members.some(
            (member) =>
              member.memberId === id &&
              (!member.repositoryId || member.repositoryId === repository.id),
          )) ||
        snapshot.projectUpdate?.repositories.some(
          (candidate) => candidate.id === repository.id && candidate.memberIds.includes(id),
        ),
    ),
  );
}
/** 生命周期对账保留已移除资源；活动列表不能把历史目录重新算入执行范围。 */
export function executionSetResourcePlans(snapshot: ExecutionSetSnapshot) {
  return [
    ...snapshot.repositories,
    ...(snapshot.projectUpdate?.repositories.filter(
      (repository) => !snapshot.repositories.some((current) => current.id === repository.id),
    ) ?? []),
  ];
}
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
