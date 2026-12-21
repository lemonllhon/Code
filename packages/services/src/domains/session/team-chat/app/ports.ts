import type {
  ModelSelection,
  TeamApproval,
  TeamCall,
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
  modelSelection?: ModelSelection;
  prompt: string;
  attachments?: readonly TeamMessageAttachment[];
  signal: AbortSignal;
  onSessionBound?: (sessionId: string) => void;
  onProjectWorktreeBound?: (binding: {
    executionBindingId: string;
    worktreeBranch?: string;
  }) => void;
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
