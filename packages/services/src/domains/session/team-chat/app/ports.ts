import type {
  ModelSelection,
  TeamApproval,
  TeamCall,
  TeamChatChangeEvent,
  TeamChatNotice,
  TeamMemberLiveTurn,
  TeamGoal,
  TeamMember,
  TeamMemberLivePhase,
  TeamMemoryEntry,
  TeamMessage,
  TeamMessageAttachment,
  TeamMessageToolSummary,
  TeamRoom,
  TeamRoomListFilter,
  TeamRoomSnapshot,
  TeamRoomSummary,
  TeamTask,
} from "@lcode/shared";

export interface TeamSessionRecord {
  roomId: string;
  memberId: string;
  partIndex: number;
  sessionId: string;
  project: TeamRoom["project"];
  completed: boolean;
}

export interface TeamSessionCleanupPort {
  countMessages(record: TeamSessionRecord): Promise<number | null>;
  resolveStopProject?(record: TeamSessionRecord): TeamRoom["project"];
  /** 只读原 Host 的驻留状态。冷会话或离线返回 null，不能推断为空闲。 */
  inspectActivity?(record: TeamSessionRecord): Promise<{
    activeTurnId?: string;
    pendingRequestIds: string[];
    backgroundWorkIds: string[];
  } | null>;
  cancelBackgroundWork?(record: TeamSessionRecord, workId: string): Promise<void>;
  purge(record: TeamSessionRecord): Promise<void>;
}

export interface TeamChatStorePort {
  isRoomTurnActive(roomId: string, memberId?: string): boolean;
  tryEnterRoomTurn(roomId: string, memberId: string): (() => void) | undefined;
  claimRoomDeletion(roomId: string): void;
  releaseRoomDeletion(roomId: string): void;
  isRoomDeletionClaimed(roomId: string): boolean;
  assertRoomSessionOwnership(roomId: string): void;
  listRoomSessions(roomId: string): TeamSessionRecord[];
  beginRoomDeletion(
    roomId: string,
    validate: (room: TeamRoom, sessions: TeamSessionRecord[]) => void,
  ): void;
  markRoomSessionDeleted(record: TeamSessionRecord): void;
  listRooms(filter?: TeamRoomListFilter): TeamRoomSummary[];
  getRoomSnapshot(roomId: string, afterSeq?: number): TeamRoomSnapshot | null;
  getRoom(roomId: string): TeamRoom | null;
  createRoom(room: TeamRoom, members: readonly TeamMember[]): TeamRoomSnapshot;
  updateRoom(room: TeamRoom): TeamRoom;
  deleteRoom(roomId: string): boolean;
  upsertMember(roomId: string, member: TeamMember): TeamMember;
  deleteMember(roomId: string, memberId: string): void;
  listMembers(roomId: string): TeamMember[];
  appendMessage(roomId: string, message: Omit<TeamMessage, "seq">): TeamMessage;
  listMessages(roomId: string, afterSeq?: number): TeamMessage[];
  /** 同事务维护对应的任务卡。只有首次委派需要传入标题。 */
  upsertCall(call: TeamCall, taskTitle?: string): TeamCall;
  /** 在提交本次成功结果的同一事务中判定是否为批次最后一项。 */
  finishCall(call: TeamCall): boolean;
  listCalls(roomId: string): TeamCall[];
  upsertGoal(roomId: string, goal: TeamGoal | null, pastGoals: readonly TeamGoal[]): void;
  getGoalState(roomId: string): { goal: TeamGoal | null; pastGoals: TeamGoal[] };
  upsertTask(task: TeamTask): TeamTask;
  listTasks(roomId: string): TeamTask[];
  upsertMemory(entry: TeamMemoryEntry): TeamMemoryEntry;
  deleteMemory(memoryId: string): boolean;
  listMemories(roomId: string, roleNames?: readonly string[]): TeamMemoryEntry[];
  upsertApproval(approval: TeamApproval): TeamApproval;
  listApprovals(roomId: string): TeamApproval[];
  close(): void;
}

/** 关闭窗口只解除观察。用户主动停止仍使用原有的 abort 路径。 */
export const TEAM_OBSERVER_CLOSED = Symbol("team-observer-closed");
/** 删除协调器统一停止已确认的会话，观察循环不再额外发送一次 stop。 */
export const TEAM_DELETION_STOP = Symbol("team-deletion-stop");

export interface MemberTurnRunRequest {
  room: TeamRoom;
  member: TeamMember;
  /** 只限制当前管理员协调轮，不改变会话或工作树的权限。 */
  coordinationOnly?: boolean;
  /** 旧群缺少树 ID 时只借用已有成员定位工作树，不复用其对话。 */
  worktreeSourceSessionId?: string;
  /** 只观察原任务。无可核验凭据时也不能退化成新建或重发。 */
  observeTurn?: { messageId?: string; invite?: TeamMessage };
  modelSelection?: ModelSelection;
  prompt: string;
  attachments?: readonly TeamMessageAttachment[];
  signal: AbortSignal;
  onSessionBound?: (sessionId: string) => void;
  onMessageObserved?: (messageId: string) => void;
  onProjectWorktreeBound?: (binding: {
    executionBindingId: string;
    worktreeBranch?: string;
  }) => void | false;
  onLiveProgress?: (progress: {
    phase: TeamMemberLivePhase;
    text?: string;
    activeTools?: readonly string[];
    recentTools?: TeamMemberLiveTurn["recentTools"];
    toolCount?: number;
    elapsedMs: number;
  }) => void;
  onYieldFloor?: () => void;
  onApprovalRequired?: (approval: {
    childSessionId: string;
    interactionId: string;
    title: string;
    detail: string;
    riskLevel: "low" | "medium" | "high";
  }) => void;
}

export interface MemberTurnRunResult {
  sessionId?: string;
  observedMessageId?: string;
  text: string;
  toolSummary?: TeamMessageToolSummary;
  errorCode?: string;
  errorMessage?: string;
  rateLimited?: boolean;
  cancelled?: boolean;
}

export interface TeamMemberExecutionPort {
  runMemberTurn(request: MemberTurnRunRequest): Promise<MemberTurnRunResult>;
  stopMemberSession(request: {
    room: TeamRoom;
    sessionId: string;
    forDeletion?: boolean;
  }): Promise<void>;
  resolveMemberApproval(request: {
    room: TeamRoom;
    sessionId: string;
    interactionId: string;
    decision: "approve" | "approve_always" | "reject";
    note?: string;
  }): Promise<void>;
}

export type MemberTurnOutcome = "batch_completed" | undefined;

export interface MemberTurnDispatchContext {
  inviteSeq?: number;
  assignedCall?: TeamCall;
  completedSiblingCalls?: readonly TeamCall[];
  isResume?: boolean;
  supplementText?: string;
}

export interface MemberTurnExecutorDeps {
  store: TeamChatStorePort;
  runner: TeamMemberExecutionPort;
  activeAbortByKey: Map<string, Set<AbortController>>;
  nowFn: () => number;
  notifyRoom: (roomId: string, kind: TeamChatChangeEvent["kind"], notice?: TeamChatNotice) => void;
  setLiveTurn: (roomId: string, turn: TeamMemberLiveTurn) => void;
  clearLiveTurn: (roomId: string, memberId: string) => void;
  appendSystemEvent: (
    room: TeamRoom,
    text: string,
    meta?: Record<string, unknown>,
    notice?: TeamChatNotice,
  ) => void;
  onAdminDelegations: (
    roomId: string,
    caller: TeamMember,
    delegations: ReadonlyArray<{ to: string; goal: string; taskTitle?: string }>,
  ) => Promise<void>;
}
