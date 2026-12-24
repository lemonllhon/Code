export * from "./teamChatTypes.js";
export { canResumeTeamCheckpoint } from "./teamCheckpointAdmission.js";
import { z } from "zod";
import { modelSelectionSchema } from "../providers/model-selection.js";
import {
  teamGoalSchema,
  teamMemoryScopeSchema,
  teamMessageAttachmentSchema,
  teamPermissionModeSchema,
  teamRoomProjectBindingSchema,
  teamTaskStatusSchema,
  teamWorkspaceIsolationSchema,
} from "./teamChatTypes.js";

export const teamRoomListFilterSchema = z.object({
  workspaceKey: z.string().trim().min(1).optional(),
  includeArchived: z.boolean().optional(),
});
export type TeamRoomListFilter = z.infer<typeof teamRoomListFilterSchema>;

export const teamRoomSnapshotRequestSchema = z.object({
  roomId: z.string().trim().min(1),
  afterSeq: z.number().int().nonnegative().optional(),
});
export type TeamRoomSnapshotRequest = z.infer<typeof teamRoomSnapshotRequestSchema>;

export const createTeamRoomMemberInputSchema = z.object({
  memberId: z.string().trim().min(1).optional(),
  roleName: z.string().trim().min(1),
  displayName: z.string().trim().min(1).max(40),
  avatar: z.string().trim().min(1).max(8).optional(),
  color: z.string().trim().min(1).max(24).optional(),
  readOnly: z.boolean().optional(),
  isAdmin: z.boolean().optional(),
  systemPrompt: z.string().max(12000).optional(),
  modelSelection: modelSelectionSchema.optional(),
  fallbackSelection: modelSelectionSchema.optional(),
  skills: z.array(z.string().trim().min(1)).max(32).optional(),
});
export type CreateTeamRoomMemberInput = z.infer<typeof createTeamRoomMemberInputSchema>;

export const createTeamRoomInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  announcement: z.string().max(2000).optional(),
  project: teamRoomProjectBindingSchema.nullable().optional(),
  permissionMode: teamPermissionModeSchema.optional(),
  members: z.array(createTeamRoomMemberInputSchema).min(1).max(12),
  initialPrompt: z.string().max(16000).optional(),
});
export type CreateTeamRoomInput = z.infer<typeof createTeamRoomInputSchema>;

export const parseQuickTeamProjectCandidateSchema = z.object({
  workspaceKey: z.string().trim().min(1),
  workspacePath: z.string().trim().min(1),
  workspaceIdentity: z.string().trim().min(1).optional(),
  remoteSessionId: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1),
  isRemote: z.boolean().optional(),
});
export type ParseQuickTeamProjectCandidate = z.infer<typeof parseQuickTeamProjectCandidateSchema>;

export const parseQuickTeamModelCandidateSchema = z.object({
  providerId: z.string().trim().min(1),
  providerName: z.string().trim().min(1),
  modelId: z.string().trim().min(1),
  modelName: z.string().trim().min(1).optional(),
});
export type ParseQuickTeamModelCandidate = z.infer<typeof parseQuickTeamModelCandidateSchema>;

export const parseQuickTeamRoleCandidateSchema = z.object({
  roleName: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  readOnly: z.boolean().optional(),
  color: z.string().optional(),
  defaultModelSelection: modelSelectionSchema.optional(),
  skills: z.array(z.string()).optional(),
});
export type ParseQuickTeamRoleCandidate = z.infer<typeof parseQuickTeamRoleCandidateSchema>;

export const parseQuickTeamInputSchema = z.object({
  prompt: z.string().trim().min(1).max(4000),
  projects: z.array(parseQuickTeamProjectCandidateSchema).max(200).default([]),
  roles: z.array(parseQuickTeamRoleCandidateSchema).max(64).default([]),
  models: z.array(parseQuickTeamModelCandidateSchema).max(200).default([]),
  defaultModelSelection: modelSelectionSchema.optional(),
});
export type ParseQuickTeamInput = z.infer<typeof parseQuickTeamInputSchema>;

export const quickTeamDraftSchema = z.object({
  roomName: z.string().trim().min(1),
  project: teamRoomProjectBindingSchema.nullable(),
  projectMatchReason: z.string(),
  isolation: teamWorkspaceIsolationSchema,
  members: z.array(createTeamRoomMemberInputSchema).min(1),
  initialPrompt: z.string(),
});
export type QuickTeamDraft = z.infer<typeof quickTeamDraftSchema>;

export const teamRoomDeletionRequestSchema = z.strictObject({ roomId: z.string().trim().min(1) });
export const teamRoomDeletionPreviewSchema = z.strictObject({
  roomId: z.string().min(1),
  roomName: z.string().min(1),
  memberCount: z.number().int().nonnegative(),
  sessionCount: z.number().int().nonnegative(),
  messageCount: z.number().int().nonnegative().nullable(),
  completedCount: z.number().int().nonnegative(),
  hasActive: z.boolean(),
  hasWorktree: z.boolean(),
  confirmationToken: z.string().min(1),
  pending: z.boolean(),
});
export type TeamRoomDeletionPreview = z.infer<typeof teamRoomDeletionPreviewSchema>;

export const teamRoomMutationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rename"),
    roomId: z.string().trim().min(1),
    name: z.string().trim().min(1).max(80),
  }),
  z.object({
    kind: z.literal("archive"),
    roomId: z.string().trim().min(1),
    archived: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal("delete"),
    roomId: z.string().trim().min(1),
    confirmationToken: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal("bindProject"),
    roomId: z.string().trim().min(1),
    project: teamRoomProjectBindingSchema.nullable(),
  }),
  z.object({
    kind: z.literal("setPermissionMode"),
    roomId: z.string().trim().min(1),
    permissionMode: teamPermissionModeSchema,
  }),
  z.object({
    kind: z.literal("addMember"),
    roomId: z.string().trim().min(1),
    member: createTeamRoomMemberInputSchema,
  }),
  z.object({
    kind: z.literal("removeMember"),
    roomId: z.string().trim().min(1),
    memberId: z.string().trim().min(1),
  }),
  z.object({
    kind: z.literal("updateMemberModel"),
    roomId: z.string().trim().min(1),
    memberId: z.string().trim().min(1),
    modelSelection: modelSelectionSchema.nullable().optional(),
    fallbackSelection: modelSelectionSchema.nullable().optional(),
  }),
  z.object({
    kind: z.literal("updateMemberSkills"),
    roomId: z.string().trim().min(1),
    memberId: z.string().trim().min(1),
    skills: z.array(z.string().trim().min(1)).max(32),
  }),
  z.object({
    kind: z.literal("updateGoal"),
    roomId: z.string().trim().min(1),
    goal: teamGoalSchema.nullable(),
  }),
  z.object({
    kind: z.literal("upsertTask"),
    roomId: z.string().trim().min(1),
    taskId: z.string().trim().min(1).optional(),
    ownerMemberId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(200),
    status: teamTaskStatusSchema.optional(),
    progress: z.string().max(300).optional(),
    resultSummary: z.string().max(2000).optional(),
  }),
  z.object({
    kind: z.literal("addTaskNote"),
    roomId: z.string().trim().min(1),
    taskId: z.string().trim().min(1),
    note: z.string().trim().min(1).max(500),
  }),
  z.object({
    kind: z.literal("addMemory"),
    roomId: z.string().trim().min(1),
    scope: teamMemoryScopeSchema,
    scopeKey: z.string().trim().min(1),
    title: z.string().trim().min(1).max(160),
    content: z.string().trim().min(1).max(2000),
  }),
  z.object({
    kind: z.literal("deleteMemory"),
    roomId: z.string().trim().min(1),
    memoryId: z.string().trim().min(1),
  }),
]);
export type TeamRoomMutation = z.infer<typeof teamRoomMutationSchema>;

export const sendTeamMessageInputSchema = z.object({
  roomId: z.string().trim().min(1),
  text: z.string().trim().min(1).max(32000),
  attachments: z.array(teamMessageAttachmentSchema).max(20).optional(),
  clientMessageId: z.string().trim().min(1).optional(),
});
export type SendTeamMessageInput = z.infer<typeof sendTeamMessageInputSchema>;

export const teamMessageReceiptSchema = z.object({
  roomId: z.string().trim().min(1),
  messageId: z.string().trim().min(1),
  seq: z.number().int().positive(),
  resumedCheckpoint: z.boolean().default(false),
  invitedMemberIds: z.array(z.string()).default([]),
});
export type TeamMessageReceipt = z.infer<typeof teamMessageReceiptSchema>;

export const teamRoomControlInputSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("resumeCheckpoint"),
    roomId: z.string().trim().min(1),
    memberId: z.string().trim().min(1).optional(),
    modelSelection: modelSelectionSchema.optional(),
    applyToAllBlocked: z.boolean().optional(),
    supplementText: z.string().max(4000).optional(),
  }),
  z.object({
    action: z.literal("pauseGoal"),
    roomId: z.string().trim().min(1),
    stopActiveWork: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("resumeGoal"),
    roomId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("stopGoal"),
    roomId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("stopMember"),
    roomId: z.string().trim().min(1),
    memberId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("stopAll"),
    roomId: z.string().trim().min(1),
  }),
  z.object({
    action: z.literal("resolveApproval"),
    roomId: z.string().trim().min(1),
    approvalId: z.string().trim().min(1),
    decision: z.enum(["approve", "approve_always", "reject"]),
    note: z.string().max(1000).optional(),
  }),
]);
export type TeamRoomControlInput = z.infer<typeof teamRoomControlInputSchema>;

export const listTeamMemoriesInputSchema = z.object({
  roomId: z.string().trim().min(1),
  roleNames: z.array(z.string().trim().min(1)).max(32).optional(),
});
export type ListTeamMemoriesInput = z.infer<typeof listTeamMemoriesInputSchema>;

export const teamChatNoticeSchema = z.object({
  kind: z.enum([
    "stage_passed",
    "rate_limited",
    "approval_required",
    "goal_completed",
    "stagnant_paused",
  ]),
  roomId: z.string().trim().min(1),
  roomName: z.string().trim().min(1),
  summary: z.string().trim().min(1),
  memberId: z.string().optional(),
});
export type TeamChatNotice = z.infer<typeof teamChatNoticeSchema>;

export const teamChatChangeEventSchema = z.object({
  roomId: z.string().trim().min(1),
  seq: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  kind: z.enum(["created", "updated", "message", "deleted", "notice", "progress"]),
  notice: teamChatNoticeSchema.optional(),
});
export type TeamChatChangeEvent = z.infer<typeof teamChatChangeEventSchema>;
