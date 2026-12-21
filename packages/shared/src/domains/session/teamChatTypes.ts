import { z } from "zod";
import { modelSelectionSchema } from "../providers/model-selection.js";

export const TEAM_CHAT_CONTEXT_PROMPT_PREFIX = "<lcode_team_context ";

export function isTeamChatInternalSessionTitle(title?: string | null): boolean {
  return typeof title === "string" && title.trimStart().startsWith(TEAM_CHAT_CONTEXT_PROMPT_PREFIX);
}

export const teamWorkspaceIsolationSchema = z.enum(["shared", "worktree"]);
export type TeamWorkspaceIsolation = z.infer<typeof teamWorkspaceIsolationSchema>;

export const teamPermissionModeSchema = z.enum(["plan", "build", "edit", "yolo"]);
export type TeamPermissionMode = z.infer<typeof teamPermissionModeSchema>;

export const teamRoomStatusSchema = z.enum([
  "idle",
  "running",
  "paused_rate_limit",
  "paused_stagnant",
  "paused_approval",
  "archived",
]);
export type TeamRoomStatus = z.infer<typeof teamRoomStatusSchema>;

export const teamMemberStatusSchema = z.enum([
  "idle",
  "working",
  "done",
  "rate_limited",
  "failed",
  "paused",
  "awaiting_approval",
]);
export type TeamMemberStatus = z.infer<typeof teamMemberStatusSchema>;

export const teamMessageEnvelopeSchema = z.enum([
  "visible",
  "invite",
  "call",
  "result",
  "event",
  "approval",
]);
export type TeamMessageEnvelope = z.infer<typeof teamMessageEnvelopeSchema>;

export const teamCallStatusSchema = z.enum([
  "queued",
  "running",
  "done",
  "rate_limited",
  "failed",
  "paused",
  "cancelled",
]);
export type TeamCallStatus = z.infer<typeof teamCallStatusSchema>;

export const teamGoalStatusSchema = z.enum(["drafting", "active", "paused", "complete", "stopped"]);
export type TeamGoalStatus = z.infer<typeof teamGoalStatusSchema>;

export const teamTaskStatusSchema = z.enum(["active", "review", "blocked", "done", "cancelled"]);
export type TeamTaskStatus = z.infer<typeof teamTaskStatusSchema>;

export const teamRoomProjectBindingSchema = z.object({
  workspaceKey: z.string().trim().min(1),
  workspacePath: z.string().trim().min(1),
  workspaceIdentity: z.string().trim().min(1).optional(),
  remoteSessionId: z.string().trim().min(1).optional(),
  projectLabel: z.string().trim().min(1).optional(),
  isolation: teamWorkspaceIsolationSchema.default("shared"),
  executionBindingId: z.string().trim().min(1).optional(),
  worktreeBranch: z.string().trim().min(1).optional(),
});
export type TeamRoomProjectBinding = z.infer<typeof teamRoomProjectBindingSchema>;

export const teamMemberSchema = z.object({
  memberId: z.string().trim().min(1),
  roleName: z.string().trim().min(1),
  displayName: z.string().trim().min(1),
  avatar: z.string().trim().min(1).default("M"),
  color: z.string().trim().min(1).default("blue"),
  readOnly: z.boolean().default(false),
  isAdmin: z.boolean().default(false),
  systemPrompt: z.string().max(12000).optional(),
  modelSelection: modelSelectionSchema.optional(),
  fallbackSelection: modelSelectionSchema.optional(),
  skills: z.array(z.string().trim().min(1)).max(32).default([]),
  boundSessionId: z.string().trim().min(1).optional(),
  status: teamMemberStatusSchema.default("idle"),
  lastErrorCode: z.string().optional(),
  lastErrorMessage: z.string().optional(),
  /** 已受理但跟踪中断时的原用户消息。恢复只能读取该消息对应的答复。 */
  lastTurnMessageId: z.string().min(1).optional(),
  lastFailureSource: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("invite"), seq: z.number().int().positive() }),
      z.object({ kind: z.literal("call"), callId: z.string().min(1) }),
      z.object({ kind: z.literal("summary"), batchId: z.string().min(1) }),
    ])
    .optional(),
  activeTaskSummary: z.string().optional(),
  lastReadSeq: z.number().int().nonnegative().default(0),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const teamMessageToolSummarySchema = z.object({
  toolCount: z.number().int().nonnegative().default(0),
  editedFiles: z.number().int().nonnegative().default(0),
  elapsedMs: z.number().int().nonnegative().optional(),
  details: z.array(z.string().max(300)).max(24).default([]),
  running: z.boolean().optional(),
  yieldedFloor: z.boolean().optional(),
});
export type TeamMessageToolSummary = z.infer<typeof teamMessageToolSummarySchema>;

export const teamMessageAttachmentSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  path: z.string().optional(),
  mimeType: z.string().optional(),
  isImage: z.boolean().optional(),
  bytes: z.number().int().nonnegative().optional(),
  previewDataUrl: z.string().max(524288).optional(),
});
export type TeamMessageAttachment = z.infer<typeof teamMessageAttachmentSchema>;

export const teamMessageSchema = z.object({
  seq: z.number().int().positive(),
  roomId: z.string().trim().min(1),
  messageId: z.string().trim().min(1),
  partIndex: z.number().int().nonnegative().default(1),
  envelope: teamMessageEnvelopeSchema,
  senderType: z.enum(["user", "member", "system"]),
  senderMemberId: z.string().optional(),
  senderName: z.string().trim().min(1),
  senderRole: z.string().optional(),
  senderModel: z.string().optional(),
  text: z.string(),
  mentions: z.array(z.string()).default([]),
  attachments: z.array(teamMessageAttachmentSchema).default([]),
  toolSummary: teamMessageToolSummarySchema.optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
  createdAt: z.number().int().nonnegative(),
});
export type TeamMessage = z.infer<typeof teamMessageSchema>;

export const teamCallSchema = z.object({
  callId: z.string().trim().min(1),
  roomId: z.string().trim().min(1),
  batchId: z.string().trim().min(1),
  callerMemberId: z.string().trim().min(1),
  targetMemberId: z.string().trim().min(1),
  goal: z.string().trim().min(1).max(4000),
  status: teamCallStatusSchema,
  attempt: z.number().int().positive().default(1),
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative().optional(),
  resultSummary: z.string().max(6000).optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().max(1000).optional(),
  progressSignature: z.string().optional(),
});
export type TeamCall = z.infer<typeof teamCallSchema>;

export function isTeamTurnObservation(errorCode?: string, errorMessage?: string): boolean {
  // 旧版的手动重试会把 timeout 覆盖成忙碌拒发，不能在原任务结束后变为普通重发。
  return (
    errorCode === "member_turn_timeout" ||
    errorCode === "member_turn_unconfirmed" ||
    (errorCode === "session_unavailable" &&
      Boolean(errorMessage?.startsWith("原会话仍在执行或等待审批")))
  );
}

export function isTeamSessionFailure(errorCode?: string, errorMessage?: string): boolean {
  if (isTeamTurnObservation(errorCode, errorMessage)) return true;
  const code = errorCode?.toLowerCase();
  if (
    code === "session_not_found" ||
    code === "session_unavailable" ||
    code === "session_busy_before_send" ||
    code === "proto.sessionnotfound"
  ) {
    return true;
  }
  // 旧版本将 V4 拒绝统一存成 execution_error，只有明确的协议错误才能判定为会话丢失。
  return (
    (!code || code === "execution_error") &&
    /(?:^|\bsendText rejected\s*\()proto\.sessionNotFound(?:$|\))/iu.test(
      errorMessage?.trim() ?? "",
    )
  );
}

export function resolveTeamCheckpoint(members: readonly TeamMember[], calls: readonly TeamCall[]) {
  const failed = members.filter((m) => m.status === "failed" || m.status === "rate_limited");
  const newest = failed.toSorted((a, b) => b.updatedAt - a.updatedAt)[0];
  const source = newest?.lastFailureSource;
  if (source?.kind === "invite") {
    const blockedMembers = failed.filter(
      (m) => m.lastFailureSource?.kind === "invite" && m.lastFailureSource.seq === source.seq,
    );
    return { blockedMembers, blockedCalls: [], doneCalls: [] };
  }
  if (newest && source?.kind === "summary") {
    const doneCalls = calls.filter(
      (call) => call.batchId === source.batchId && call.status === "done",
    );
    return { blockedMembers: [newest], blockedCalls: [], doneCalls };
  }
  const byMember = new Map(failed.map((member) => [member.memberId, member]));
  // 直接邀请没有委派记录。不能仅凭群里最后一次委派，重跑历史任务或带入无关成果。
  const lastBatchId = calls.at(-1)?.batchId;
  const matching = calls.filter((call) => {
    const member = byMember.get(call.targetMemberId);
    if (!member || member.status !== call.status) return false;
    if (member.lastFailureSource)
      return (
        member.lastFailureSource.kind === "call" && member.lastFailureSource.callId === call.callId
      );
    return (
      call.batchId === lastBatchId &&
      (!call.errorCode || !member.lastErrorCode || call.errorCode === member.lastErrorCode) &&
      (!call.errorMessage ||
        !member.lastErrorMessage ||
        call.errorMessage === member.lastErrorMessage)
    );
  });
  const batchId = matching.find((call) => call.targetMemberId === newest?.memberId)?.batchId;
  const blockedCalls = matching.filter((call) => call.batchId === batchId);
  const blockedMembers = failed.filter((member) =>
    batchId
      ? blockedCalls.some((call) => call.targetMemberId === member.memberId)
      : member === newest,
  );
  const doneCalls = calls.filter((call) => call.batchId === batchId && call.status === "done");
  return { blockedMembers, blockedCalls, doneCalls };
}

export const teamGoalTaskSchema = z.object({
  id: z.string().trim().min(1),
  memberId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(300),
  status: z.enum(["pending", "working", "reported", "done"]).default("pending"),
  summary: z.string().max(1200).optional(),
});
export type TeamGoalTask = z.infer<typeof teamGoalTaskSchema>;

export const teamGoalStageSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  acceptance: z.string().max(1000).default(""),
  status: z.enum(["pending", "active", "passed"]).default("pending"),
  evidence: z.string().max(2000).optional(),
  reworkNote: z.string().max(1000).optional(),
  tasks: z.array(teamGoalTaskSchema).max(16).default([]),
});
export type TeamGoalStage = z.infer<typeof teamGoalStageSchema>;

export const teamGoalSchema = z.object({
  id: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  objective: z.string().trim().min(1).max(2000),
  acceptance: z.string().max(2000).default(""),
  constraints: z.array(z.string().max(400)).max(24).default([]),
  status: teamGoalStatusSchema.default("active"),
  currentStageIndex: z.number().int().nonnegative().default(0),
  stages: z.array(teamGoalStageSchema).max(12).default([]),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamGoal = z.infer<typeof teamGoalSchema>;

export const teamTaskNoteSchema = z.object({
  text: z.string().trim().min(1).max(500),
  createdAt: z.number().int().nonnegative(),
});

export const teamTaskSchema = z.object({
  taskId: z.string().trim().min(1),
  roomId: z.string().trim().min(1),
  ownerMemberId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(200),
  status: teamTaskStatusSchema.default("active"),
  progress: z.string().max(300).optional(),
  resultSummary: z.string().max(2000).optional(),
  notes: z.array(teamTaskNoteSchema).max(20).default([]),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamTask = z.infer<typeof teamTaskSchema>;

export const teamMemoryScopeSchema = z.enum(["group", "role"]);
export type TeamMemoryScope = z.infer<typeof teamMemoryScopeSchema>;

export const teamMemoryEntrySchema = z.object({
  memoryId: z.string().trim().min(1),
  scope: teamMemoryScopeSchema,
  scopeKey: z.string().trim().min(1),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(2000),
  sourceRoomId: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamMemoryEntry = z.infer<typeof teamMemoryEntrySchema>;

export const teamApprovalSchema = z.object({
  approvalId: z.string().trim().min(1),
  roomId: z.string().trim().min(1),
  memberId: z.string().trim().min(1),
  childSessionId: z.string().optional(),
  interactionId: z.string().trim().min(1),
  title: z.string().trim().min(1).max(240),
  detail: z.string().max(2000).default(""),
  riskLevel: z.enum(["low", "medium", "high"]).default("medium"),
  status: z.enum(["pending", "approved", "rejected"]).default("pending"),
  createdAt: z.number().int().nonnegative(),
  resolvedAt: z.number().int().nonnegative().optional(),
});
export type TeamApproval = z.infer<typeof teamApprovalSchema>;

export const teamRoomSchema = z.object({
  roomId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(80),
  announcement: z.string().max(2000).default(""),
  project: teamRoomProjectBindingSchema.nullable().default(null),
  permissionMode: teamPermissionModeSchema.default("build"),
  adminMemberId: z.string().nullable().default(null),
  partIndex: z.number().int().positive().default(1),
  status: teamRoomStatusSchema.default("idle"),
  deletionPending: z.boolean().optional(),
  stagnantCount: z.number().int().nonnegative().default(0),
  lastProgressSignature: z.string().optional(),
  revision: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  archivedAt: z.number().int().nonnegative().optional(),
});
export type TeamRoom = z.infer<typeof teamRoomSchema>;

export const teamRoomSummarySchema = z.object({
  room: teamRoomSchema,
  members: z.array(teamMemberSchema),
  activeGoalTitle: z.string().optional(),
  activeGoalStageLabel: z.string().optional(),
  pendingApprovalCount: z.number().int().nonnegative().default(0),
  rateLimitedMemberCount: z.number().int().nonnegative().default(0),
  lastMessagePreview: z.string().optional(),
  lastMessageAt: z.number().int().nonnegative().optional(),
  latestSeq: z.number().int().nonnegative().default(0),
});
export type TeamRoomSummary = z.infer<typeof teamRoomSummarySchema>;

export const teamMemberLivePhaseSchema = z.enum([
  "preparing_worktree",
  "initializing",
  "thinking",
  "running_tools",
  "streaming",
]);
export type TeamMemberLivePhase = z.infer<typeof teamMemberLivePhaseSchema>;

// 快速工具可能在两次快照之间完成。只传成员可见的摘要，避免原始输入和输出进入群快照。
const teamLiveToolSchema = z.strictObject({
  tool: z.string().min(1).max(120),
  status: z.enum(["pending", "running", "completed", "error"]),
  target: z.string().min(1).max(120).optional(),
});

export const teamMemberLiveTurnSchema = z.object({
  memberId: z.string().trim().min(1),
  phase: teamMemberLivePhaseSchema,
  text: z.string().max(16000).default(""),
  activeTools: z.array(z.string().max(120)).max(12).default([]),
  recentTools: z.array(teamLiveToolSchema).max(12).optional(),
  toolCount: z.number().int().nonnegative().default(0),
  elapsedMs: z.number().int().nonnegative().default(0),
  updatedAt: z.number().int().nonnegative(),
});
export type TeamMemberLiveTurn = z.infer<typeof teamMemberLiveTurnSchema>;

export const teamRoomSnapshotSchema = z.object({
  room: teamRoomSchema,
  members: z.array(teamMemberSchema),
  messages: z.array(teamMessageSchema),
  calls: z.array(teamCallSchema),
  goal: teamGoalSchema.nullable(),
  pastGoals: z.array(teamGoalSchema).default([]),
  tasks: z.array(teamTaskSchema),
  approvals: z.array(teamApprovalSchema),
  memories: z.array(teamMemoryEntrySchema),
  liveTurns: z.array(teamMemberLiveTurnSchema).optional(),
  latestSeq: z.number().int().nonnegative(),
  fromSeq: z.number().int().nonnegative(),
  isIncremental: z.boolean().default(false),
  revision: z.number().int().nonnegative(),
});
export type TeamRoomSnapshot = z.infer<typeof teamRoomSnapshotSchema>;
