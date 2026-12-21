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

export interface TeamChatStorePort {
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
  upsertCall(call: TeamCall): TeamCall;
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

export interface MemberTurnRunRequest {
  room: TeamRoom;
  member: TeamMember;
  /** 旧群缺少树 ID 时只借用已有成员定位工作树，不复用其对话。 */
  worktreeSourceSessionId?: string;
  modelSelection?: ModelSelection;
  prompt: string;
  attachments?: readonly TeamMessageAttachment[];
  signal: AbortSignal;
  onSessionBound?: (sessionId: string) => void;
  onProjectWorktreeBound?: (binding: {
    executionBindingId: string;
    worktreeBranch?: string;
  }) => void | false;
  onLiveProgress?: (progress: {
    phase: TeamMemberLivePhase;
    text?: string;
    activeTools?: readonly string[];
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
  text: string;
  toolSummary?: TeamMessageToolSummary;
  errorCode?: string;
  errorMessage?: string;
  rateLimited?: boolean;
  cancelled?: boolean;
}

export interface TeamMemberExecutionPort {
  runMemberTurn(request: MemberTurnRunRequest): Promise<MemberTurnRunResult>;
  stopMemberSession(request: { room: TeamRoom; sessionId: string }): Promise<void>;
  resolveMemberApproval(request: {
    room: TeamRoom;
    sessionId: string;
    interactionId: string;
    decision: "approve" | "approve_always" | "reject";
    note?: string;
  }): Promise<void>;
}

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
  activeAbortByKey: Map<string, AbortController>;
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
