export * from "./session-store/memory-evidence.js";
import type {
  LCodeSessionWorktreeRebindParams,
  LCodeSessionWorktreeRebindResult,
} from "@lcode/shared";
import type { MessageId, PartId, ProjectId, SessionId } from "./shared.js";
import type { TodoItem } from "../tools/todo.js";
import type { SessionGoal, GoalStatus } from "../tools/target.js";
import type { GoalAcceptance } from "../tools/goal-evidence.js";
import type {
  BeginGoalEvidenceExecutionInput,
  BeginGoalEvidenceExecutionResult,
  GoalEvidenceHeadToken,
} from "../tools/goal-evidence-head.js";
import type {
  ContextCapsule,
  ContextCapsuleCommitResult,
  ContextCapsuleAttachInput,
} from "./session-store/context-capsule.js";
import type { PermissionRuleset } from "./permission.port.js";
import type {
  DiscoverSessionHistoryInput,
  DiscoveredSessionHistory,
} from "./session-store/history-discovery.js";
export * from "./session-store/history-discovery.js";
import type { CollaborationMode } from "./session.port.js";
import type {
  CreateSessionInput,
  SessionInfo,
  UpdateSessionInput,
  ListSessionsInput,
  ClaimLegacySessionWorkspaceInput,
  RepairLegacyRemoteSessionWorkspaceInput,
  RepairRemoteSessionPathsInput,
  SessionRevert,
  FileDiff,
} from "./session-store/session-records.js";
import type {
  ForkChildSessionMetadata,
  ForkCommitBundle,
  SharedContextImportCommitBundle,
  SharedContextImportTransition,
} from "./session-store/session-transactions.js";
import type { MessageInfo } from "./session-store/messages.js";
import type {
  MessagePart,
  MessageWithParts,
  ReadSessionTranscriptSnapshotInput,
  ReadSessionTranscriptWindowInput,
  SessionTranscriptSnapshot,
  SessionTranscriptWindow,
} from "./session-store/transcript.js";
import type {
  SessionEntryInfo,
  SessionEntryType,
  SessionInputDelivery,
  SessionInputStatus,
  SessionInputRecord,
} from "./session-store/session-ledger.js";

export interface LocalSettingStorePort {
  getProjectPermissionMode(
    projectID: ProjectId,
  ): CollaborationMode | null | Promise<CollaborationMode | null>;
  saveProjectPermissionMode(input: {
    mode: CollaborationMode;
    projectID: ProjectId;
  }): CollaborationMode | Promise<CollaborationMode>;
}

export interface SessionStorePort {
  /** 按完整工作区身份查询/永久清理；事务内校验完整集合，并保留 ID journal 供诊断清理重试。 */
  workspaceCleanup?(
    input: import("@lcode/shared").LCodeSessionWorkspaceCleanupParams,
  ): Promise<{ sessionIds: string[] }>;
  /** 按单任务归属查询/永久清理该顶层会话及其内部衍生子会话（不影响项目、工作树与独立分叉任务）。 */
  taskCleanup?(
    input: import("@lcode/shared").LCodeSessionTaskCleanupParams,
  ): Promise<import("@lcode/shared").LCodeSessionTaskCleanupResult>;
  /**
   * 受信 Host 环境重绑；无 expectedSessionIds 仅校验/查询全部 latest binding。
   * 提交须携带已关闭 resident 的完整查询集合，BEGIN IMMEDIATE 内重读并整批 CAS；
   * 已 new 幂等，scope/ref/集合变化均回滚，禁止调用方选择部分 session。
   */
  worktreeRebind?(
    input: LCodeSessionWorktreeRebindParams & { expectedSessionIds?: readonly string[] },
  ): Promise<LCodeSessionWorktreeRebindResult>;
  /** 受信 Host 的工作树删除维护接口；查询和永久删除均校验绑定及源/执行身份。 */
  worktreeCleanup?(input: {
    /** 匹配单树 binding 或协作引用中的同 ID/path/identity 资源，并核验原目录归属。 */
    executionBindingId: string;
    executionSetId?: string;
    originWorkspacePath: string;
    originWorkspaceIdentity?: string;
    workspacePath: string;
    workspaceIdentity?: string;
    sessionIds?: string[];
    /** 原 journal 的收集锚点；存在的锚点仍需证明范围，缺失父会话可用于核验同范围后代。 */
    seedSessionIds?: string[];
  }): Promise<{ sessionIds: string[] }>;
  createSession(input: CreateSessionInput): Promise<SessionInfo>;
  /** legacy 兼容原语；V4 stable/compact-edit fork 禁止调用，统一走 commitForkBundle。 */
  createForkedSessionWithMetadata?(
    input: CreateSessionInput,
    metadata: ForkChildSessionMetadata,
  ): Promise<SessionInfo>;
  /** V4 stable/compact-edit fork 的唯一事务入口。legacy workspace fork 不调用。 */
  commitForkBundle?(bundle: ForkCommitBundle): Promise<SessionInfo>;
  /** 同一稳定版本复用清单；首次捕获原子冻结正文，不创建 runtime。 */
  captureSelectionSideContext?(input: {
    sessionID: SessionId;
    activeTurnId?: string;
  }): Promise<import("./session-store/session-transactions.js").SelectionSideContextSnapshot>;
  commitSharedContextImportBundle?(bundle: SharedContextImportCommitBundle): Promise<SessionInfo>;
  transitionSharedContextImport?(input: SharedContextImportTransition): Promise<boolean>;
  /** Independent provenance for an already accepted real-user turn; never writes shared_context. */
  commitContextCapsule?(
    capsule: ContextCapsule,
    options?: { signal?: AbortSignal },
  ): Promise<ContextCapsuleCommitResult>;
  readContextCapsule?(input: {
    sessionId: SessionId;
    capsuleId: string;
  }): Promise<ContextCapsule | undefined>;
  attachContextCapsulesToInput?(
    input: ContextCapsuleAttachInput,
    options?: { signal?: AbortSignal },
  ): Promise<boolean>;
  updateSession(input: UpdateSessionInput): Promise<SessionInfo>;
  getSession(sessionID: SessionId): Promise<SessionInfo | null>;
  listSessions(input?: ListSessionsInput): Promise<SessionInfo[]>;
  discoverSessionHistory?(input: DiscoverSessionHistoryInput): Promise<DiscoveredSessionHistory>;
  /**
   * 用 host task-index allowlist 为旧远端 session 补写 workspace identity。
   * 实现必须同时校验 id、directory 与 workspace_id is null，禁止覆盖已有 identity。
   */
  claimLegacySessionWorkspace?(input: ClaimLegacySessionWorkspaceInput): Promise<number>;
  /**
   * 修复曾把 remote identity 写入 directory/path 的单条历史 session。
   * 实现必须校验 session id、NULL workspace_id 及旧目录精确匹配，禁止批量路径迁移。
   */
  repairLegacyRemoteSessionWorkspace?(
    input: RepairLegacyRemoteSessionWorkspaceInput,
  ): Promise<boolean>;
  /**
   * 已有 remote identity 的维护性路径自愈 CAS。
   * 实现只能更新 directory、path 和单调 time_updated，禁止写回其它 session 元数据。
   */
  repairRemoteSessionPaths?(input: RepairRemoteSessionPathsInput): Promise<boolean>;
  saveMessage(input: MessageInfo, copyFrom?: { sessionID: SessionId; id: string }): Promise<void>;
  removeMessage(input: { sessionID: SessionId; messageID: MessageId }): Promise<void>;
  savePart(input: MessagePart, copyFrom?: { sessionID: SessionId; id: string }): Promise<void>;
  /** 单 message 原子提交；保留原 part 身份/签名/顺序，任意失败整批回滚。 */
  saveParts(input: {
    sessionID: SessionId;
    messageID: MessageId;
    parts: readonly MessagePart[];
    /**
     * `before_tool_parts` 用于 assistant 的 reasoning/text 批量提交：当安全只读工具在流式阶段
     * 已提前落盘时，在同一事务内将新增内容原子前置到首个 tool part 之前，避免冷恢复倒置。
     */
    placement?: "append" | "before_tool_parts";
  }): Promise<void>;
  removePart(input: { sessionID: SessionId; messageID: MessageId; partID: PartId }): Promise<void>;
  messageWithParts(input: {
    sessionID: SessionId;
    messageID: MessageId;
  }): Promise<MessageWithParts | null>;
  /** 完整逻辑历史包含 model-only 不可变继承上下文；UI bounded transcript 仅取 child 自身物理行。 */
  messages(input: { sessionID: SessionId }): Promise<MessageWithParts[]>;
  /** 与 messages 相同的可见顺序；普通 actor 的计数不加载正文。 */
  countMessages?(input: { sessionID: SessionId }): Promise<number>;
  readMessagePrefix?(input: { sessionID: SessionId; limit: number }): Promise<MessageWithParts[]>;
  /** 与 messages 相同的可见顺序，但仅解码 message 表头（不读 part 表），供 revert 裁剪与尾窗切分复用。 */
  messageInfos?(input: { sessionID: SessionId }): Promise<MessageInfo[]>;
  /** 按精确 messageIDs 集合加载对应消息及其全部 part（保序）。 */
  messagesByIds?(input: {
    sessionID: SessionId;
    messageIDs: readonly MessageId[];
  }): Promise<MessageWithParts[]>;
  /** 统计目标会话的物理 part 行数，供尾窗冷加载计算安全 rowId 预留基址。 */
  countParts?(input: { sessionID: SessionId }): Promise<number>;
  /** 仅读取目标会话中用于上下文趋势的 compaction / context_compaction part。 */
  readCompactionParts?(input: { sessionID: SessionId }): Promise<MessagePart[]>;
  /** 查找目标会话中包含指定工具名调用的 messageID 列表（如 ExitPlanMode 计划目录按需补齐）。 */
  findMessageIdsWithToolName?(input: {
    sessionID: SessionId;
    toolName: string;
  }): Promise<MessageId[]>;
  /** 与种子完成凭据同事务写入；已有目标尾部保留。 */
  commitTranscriptSeed?(input: {
    entry: SessionEntryInfo;
    messages: MessageWithParts[];
  }): Promise<void>;
  /**
   * Optional bounded, atomic transcript capability. Production SQLite hosts implement this while
   * legacy hosts may retain the messages + getSession compatibility path.
   */
  readTranscriptSnapshot?(
    input: ReadSessionTranscriptSnapshotInput,
  ): Promise<SessionTranscriptSnapshot>;
  /** 原子读取截至锚点的有界最近窗口；缺能力时自动复盘跳过，禁止全量兜底。 */
  readTranscriptWindow?(input: ReadSessionTranscriptWindowInput): Promise<SessionTranscriptWindow>;
  /** 固定完成边界的可续读投影；不把工具输出和 reasoning 装入 JS。 */
  readMemoryReviewEvidence?(
    input: import("./session-store/memory-evidence.js").ReadMemoryReviewEvidenceInput,
  ): Promise<import("./session-store/memory-evidence.js").MemoryReviewEvidencePage>;
  saveSessionEntry?(input: SessionEntryInfo): Promise<void>;
  deleteSessionEntry?(input: { id: string; sessionID: SessionId }): Promise<void>;
  /** Strict checks reserve all matched durable heads atomically before physical execution. */
  beginGoalEvidenceExecution?(
    input: BeginGoalEvidenceExecutionInput,
  ): Promise<BeginGoalEvidenceExecutionResult>;
  sessionEntries?(input: {
    sessionID: SessionId;
    type?: SessionEntryType | string;
    limit?: number;
  }): Promise<SessionEntryInfo[]>;
  // ── session_input 账本（可选方法，旧宿主可不实现）──
  /** admission：输入已被接受（排队/待注入），durable 记账。幂等（同 id 重入更新 payload）。 */
  saveSessionInput?(input: {
    id: string;
    sessionID: SessionId;
    kind: string;
    delivery: SessionInputDelivery;
    payload: { text: string; [key: string]: unknown };
  }): Promise<void>;
  /** 显式权限切换：execution、固定队列权限和 receipt 同一事务；旧调用默认 yolo。 */
  commitPermissionFullAccess?(input: {
    sessionID: SessionId;
    queueItemIds: string[];
    mode?: import("./permission-full-access.js").SessionPermissionMode;
    execution: SessionEntryInfo;
    receipt: SessionEntryInfo;
    signal?: AbortSignal;
  }): Promise<void>;
  /** queue 编辑/重排的 durable 原子更新；只允许修改 admitted 记录。 */
  updateSessionInputs?(input: {
    sessionID: SessionId;
    updates: Array<{
      delivery?: SessionInputDelivery;
      id: string;
      intent?: import("./session.port.js").TurnInputIntentMetadata;
      text?: string;
      queuePosition?: number;
    }>;
  }): Promise<void>;
  /**
   * promotion（原子性硬要求）：账本置 promoted + user message/parts
   * 持久化在同一事务——杜绝「queue 已消费但 transcript 无 user message」的孤儿窗口。
   */
  promoteSessionInput?(input: {
    id: string;
    /** 合并的后台通知共享一条消息，按原命令分别提升。 */
    additionalInputIds?: readonly string[];
    sessionID: SessionId;
    message: MessageInfo;
    parts: MessagePart[];
  }): Promise<void>;
  /**
   * 非原子 promotion 标记：message 持久化已在别处完成的路径（background wake 的
   * synthetic notice）只补账本状态。新路径应优先用 promoteSessionInput（原子）。
   */
  markSessionInputPromoted?(input: {
    id: string;
    sessionID: SessionId;
    promotedMessageID: MessageId;
  }): Promise<void>;
  /** 终态收口：cancelled（user_removed 等）/ discarded（session_resumed / user_cleared）。 */
  settleSessionInput?(input: {
    id: string;
    sessionID: SessionId;
    status: "cancelled" | "discarded" | "failed";
    reason?: string;
  }): Promise<void>;
  listSessionInputs?(input: {
    sessionID: SessionId;
    status?: SessionInputStatus;
  }): Promise<SessionInputRecord[]>;
  /** global createSession.firstInput 查重：由 queue_<sourceCommandId> 找回真实 session。 */
  getSessionInputById?(id: string): Promise<SessionInputRecord | null>;
  readTodos(input: { sessionID: SessionId }): Promise<TodoItem[]>;
  updateTodos(input: { sessionID: SessionId; todos: TodoItem[] }): Promise<void>;
  readTarget(input: { sessionID: SessionId }): Promise<SessionGoal | null>;
  setTarget(input: {
    objective: string;
    sessionID: SessionId;
    status?: GoalStatus;
    tokenBudget?: number | null;
    acceptance?: GoalAcceptance;
  }): Promise<SessionGoal>;
  cloneTargetForFork?(input: {
    source: SessionGoal;
    sessionID: SessionId;
    status?: GoalStatus;
  }): Promise<SessionGoal>;
  createTarget(input: {
    objective: string;
    sessionID: SessionId;
    tokenBudget?: number | null;
    acceptance?: GoalAcceptance;
  }): Promise<SessionGoal | null>;
  updateTargetStatus(input: {
    sessionID: SessionId;
    status: GoalStatus;
    expected?: {
      targetID: string;
      updatedAt: number;
      stateRevision?: number;
      acceptanceHash?: string;
      evidenceHeads?: GoalEvidenceHeadToken[];
    };
  }): Promise<SessionGoal | null>;
  startTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    startedAtMs: number;
  }): Promise<SessionGoal | null>;
  heartbeatTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    seenAtMs: number;
  }): Promise<SessionGoal | null>;
  finishTargetRun?(input: {
    sessionID: SessionId;
    targetID: string;
    inputID: string;
    endedAtMs: number;
    status?: GoalStatus;
    tokensUsedDelta?: number;
  }): Promise<SessionGoal | null>;
  recoverInterruptedTargetRun?(input: { sessionID: SessionId }): Promise<SessionGoal | null>;
  accountTargetUsage(input: {
    sessionID: SessionId;
    targetID: string;
    tokensUsedDelta?: number;
    timeUsedSecondsDelta?: number;
  }): Promise<SessionGoal | null>;
  updateTargetSummaryTitle(input: {
    sessionID: SessionId;
    targetID: string;
    summaryTitle: string;
  }): Promise<SessionGoal | null>;
  clearTarget(input: { sessionID: SessionId }): Promise<boolean>;
  getProjectPermission(projectID: ProjectId): Promise<PermissionRuleset | null>;
  saveProjectPermission(input: {
    projectID: ProjectId;
    permission: PermissionRuleset;
  }): Promise<PermissionRuleset>;
  setRevert(input: {
    sessionID: SessionId;
    revert: SessionRevert;
    summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
  }): Promise<void>;
  clearRevert(sessionID: SessionId): Promise<void>;
  /**
   * 按不可变 `snapshotRef` 批量读取持久化检查点文件相对路径缓存。
   * 缺失或损坏条目按未命中处理，由调用方回源读取磁盘 checkpoint artifact。
   */
  readCheckpointFilePaths?(input: {
    snapshotRefs: readonly string[];
  }): Promise<Map<string, readonly string[]>>;
  /** 按不可变 `snapshotRef` 批量写入检查点文件相对路径缓存（幂等 upsert）。 */
  writeCheckpointFilePaths?(input: {
    entries: readonly { snapshotRef: string; paths: readonly string[] }[];
  }): Promise<void>;
}

export * from "./session-store/exports.js";
