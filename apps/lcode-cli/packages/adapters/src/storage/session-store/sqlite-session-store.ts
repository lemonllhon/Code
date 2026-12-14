import { clearSelectionContextCache } from "./repositories/selection-context-read.js";
import { sessionInputMethods } from "./store-inputs.js";
import type { LegacySessionRecoveryPlan } from "@lcode/shared";
import { recoverLegacySessions } from "./legacy-recovery.js";
import { beginGoalEvidenceExecution, saveSessionEntryWithGoalEvidence } from "./store-goal-evidence.js";
import { DatabaseSync } from "node:sqlite";
import type {
  ClaimLegacySessionWorkspaceInput,
  RepairLegacyRemoteSessionWorkspaceInput,
  RepairRemoteSessionPathsInput,
  CreateSessionInput,
  FileDiff,
  InputHistoryStorePort,
  ListSessionsInput,
  LocalSettingStorePort,
  MessageId,
  MessageInfo,
  MessageWithParts,
  PartId,
  SessionEntryInfo,
  SessionEntryType,
  ScriptWorkflowStorePort,
  SessionId,
  SessionInfo,
  SessionRevert,
  ReadSessionTranscriptSnapshotInput,
  SessionTranscriptSnapshot,
  SessionStorePort,
  UpdateSessionInput,
  UsageStorePort,
} from "@lcode/contracts";
import { SqliteSessionMigrationError } from "./errors.js";
import { workflowJournalMethods } from "./store-workflow-journal.js";
import {
  DEFAULT_SQLITE_STARTUP_LOCK_TIMEOUT_MS,
  optimizeSqliteSessionDatabase,
  runSqliteSessionMigrations,
  runSqliteSessionMigrationsAsync,
  type AsyncSqliteMigrationOptions,
} from "./migration-runner.js";
import type { ForkCommitFaultStage, SqliteSessionStoreOptions } from "./options.js";
import { ensureParentDir, getDefaultSessionDbPath } from "./paths.js";
import { maybeThrowStorageFsFault } from "../fs-fault-injection.js";
import { diagnosticStoreMethods } from "./store-diagnostics.js";
import { savePartSync } from "./repositories/message-parts.js";
import * as messageRepository from "./repositories/messages.js";
import * as sessionEntryRepository from "./repositories/session-entries.js";
import * as sessionRepository from "./repositories/sessions.js";
import * as transcriptSnapshotRepository from "./repositories/transcript-snapshot.js";
import { historyDiscoveryMethods } from "./store-history-discovery.js";
import { messagePartMethods } from "./store-message-parts.js";
import { sessionForkMethods } from "./store-fork.js";
import { sharedContextMethods } from "./store-shared-context.js";
import { contextCapsuleMethods } from "./store-context-capsule.js";
import { sessionTargetMethods } from "./store-target.js";
import { auxiliaryStoreMethods } from "./store-auxiliary.js";
import { worktreeCleanupMethods } from "./store-worktree-cleanup.js";
import { workspaceCleanupMethods } from "./store-workspace-cleanup.js";
import { taskCleanupMethods } from "./store-task-cleanup.js";
import { worktreeRebindMethods } from "./store-worktree-rebind.js";
import type { StoreMethods } from "./store-access.js";
type ForkMethods = StoreMethods<typeof sessionForkMethods>;
type SharedContextMethods = StoreMethods<typeof sharedContextMethods>;
type ContextCapsuleMethods = StoreMethods<typeof contextCapsuleMethods>;
type TargetMethods = StoreMethods<typeof sessionTargetMethods>;
type AuxiliaryMethods = StoreMethods<typeof auxiliaryStoreMethods>;
type WorkflowJournalMethods = StoreMethods<typeof workflowJournalMethods>;
type MessagePartMethods = StoreMethods<typeof messagePartMethods>;
type SessionInputMethods = StoreMethods<typeof sessionInputMethods>;
const deferredStartup = Symbol("deferredSqliteStartup");

export class SqliteSessionStore
  implements
    SessionStorePort,
    InputHistoryStorePort,
    LocalSettingStorePort,
    ScriptWorkflowStorePort,
    UsageStorePort
{
  declare savePart: StoreMethods<typeof messagePartMethods>["savePart"];
  declare saveParts: StoreMethods<typeof messagePartMethods>["saveParts"];
  // 方法由下方 descriptor 安装，declare 不生成实例字段；连接/缓存仍由本类独占。
  declare createForkedSessionWithMetadata: ForkMethods["createForkedSessionWithMetadata"];
  declare captureSelectionSideContext: ForkMethods["captureSelectionSideContext"];
  declare commitForkBundle: ForkMethods["commitForkBundle"];
  declare commitSharedContextImportBundle: SharedContextMethods["commitSharedContextImportBundle"];
  declare transitionSharedContextImport: SharedContextMethods["transitionSharedContextImport"];
  declare commitContextCapsule: ContextCapsuleMethods["commitContextCapsule"];
  declare readContextCapsule: ContextCapsuleMethods["readContextCapsule"];
  declare attachContextCapsulesToInput: ContextCapsuleMethods["attachContextCapsulesToInput"];
  declare readTodos: TargetMethods["readTodos"];
  declare updateTodos: TargetMethods["updateTodos"];
  declare readTarget: TargetMethods["readTarget"];
  declare setTarget: TargetMethods["setTarget"];
  declare cloneTargetForFork: TargetMethods["cloneTargetForFork"];
  declare createTarget: TargetMethods["createTarget"];
  declare updateTargetStatus: TargetMethods["updateTargetStatus"];
  declare startTargetRun: TargetMethods["startTargetRun"];
  declare heartbeatTargetRun: TargetMethods["heartbeatTargetRun"];
  declare finishTargetRun: TargetMethods["finishTargetRun"];
  declare recoverInterruptedTargetRun: TargetMethods["recoverInterruptedTargetRun"];
  declare accountTargetUsage: TargetMethods["accountTargetUsage"];
  declare updateTargetSummaryTitle: TargetMethods["updateTargetSummaryTitle"];
  declare clearTarget: TargetMethods["clearTarget"];
  declare recordModelUsage: AuxiliaryMethods["recordModelUsage"];
  declare upsertTurnUsage: AuxiliaryMethods["upsertTurnUsage"];
  declare upsertToolUsage: AuxiliaryMethods["upsertToolUsage"];
  declare pruneUsage: AuxiliaryMethods["pruneUsage"];
  declare queryAppUsage: AuxiliaryMethods["queryAppUsage"];
  declare queryProviderUsage: AuxiliaryMethods["queryProviderUsage"];
  declare queryTaskUsage: AuxiliaryMethods["queryTaskUsage"];
  declare recordInputHistory: AuxiliaryMethods["recordInputHistory"];
  declare recallPreviousInputHistory: AuxiliaryMethods["recallPreviousInputHistory"];
  declare getProjectPermission: AuxiliaryMethods["getProjectPermission"];
  declare saveProjectPermission: AuxiliaryMethods["saveProjectPermission"];
  declare getProjectPermissionMode: AuxiliaryMethods["getProjectPermissionMode"];
  declare saveProjectPermissionMode: AuxiliaryMethods["saveProjectPermissionMode"];
  declare upsertScriptWorkflowDefinition: AuxiliaryMethods["upsertScriptWorkflowDefinition"];
  declare createScriptWorkflowRun: AuxiliaryMethods["createScriptWorkflowRun"];
  declare updateScriptWorkflowRun: AuxiliaryMethods["updateScriptWorkflowRun"];
  declare getScriptWorkflowRun: AuxiliaryMethods["getScriptWorkflowRun"];
  declare listScriptWorkflowRuns: AuxiliaryMethods["listScriptWorkflowRuns"];
  declare createScriptWorkflowActivity: AuxiliaryMethods["createScriptWorkflowActivity"];
  declare updateScriptWorkflowActivity: AuxiliaryMethods["updateScriptWorkflowActivity"];
  declare findCachedScriptWorkflowActivity: AuxiliaryMethods["findCachedScriptWorkflowActivity"];
  declare listScriptWorkflowActivities: AuxiliaryMethods["listScriptWorkflowActivities"];
  declare appendScriptWorkflowEvent: AuxiliaryMethods["appendScriptWorkflowEvent"];
  declare listScriptWorkflowEvents: AuxiliaryMethods["listScriptWorkflowEvents"];
  declare createSessionTaskLink: AuxiliaryMethods["createSessionTaskLink"];
  declare worktreeCleanup: StoreMethods<typeof worktreeCleanupMethods>["worktreeCleanup"];
  declare workspaceCleanup: StoreMethods<typeof workspaceCleanupMethods>["workspaceCleanup"];
  declare taskCleanup: StoreMethods<typeof taskCleanupMethods>["taskCleanup"];
  declare worktreeRebind: StoreMethods<typeof worktreeRebindMethods>["worktreeRebind"];
  declare workflowJournalStore: WorkflowJournalMethods["workflowJournalStore"];
  declare hasWorkflowExecutionOwnerOrActiveRun: WorkflowJournalMethods["hasWorkflowExecutionOwnerOrActiveRun"];
  declare acquireWorkflowExecutionOwner: WorkflowJournalMethods["acquireWorkflowExecutionOwner"];

  private readonly db: DatabaseSync;
  private readonly dbPath: string;
  private readonly forkCommitFaultAt?: ForkCommitFaultStage;

  constructor(options: SqliteSessionStoreOptions = {}, startupToken?: symbol) {
    this.dbPath = options.dbPath ?? getDefaultSessionDbPath();
    this.forkCommitFaultAt = options.forkCommitFaultAt;
    const startupLockTimeoutMs =
      options.startupLockTimeoutMs ?? DEFAULT_SQLITE_STARTUP_LOCK_TIMEOUT_MS;
    try {
      ensureParentDir(this.dbPath);
      maybeThrowStorageFsFault({ operation: "sqliteOpen", path: this.dbPath });
      // 多个本地或远程 Agent 会共享同一个 session DB；timeout 必须在执行首条
      // PRAGMA 前生效，否则并发启动会在 migration prelude 直接抛 database is locked。
      this.db = new DatabaseSync(this.dbPath, { timeout: startupLockTimeoutMs });
    } catch (error) {
      throw new SqliteSessionMigrationError(
        `Failed to open SQLite session database at ${this.dbPath}`,
        {
          cause: error,
          dbPath: this.dbPath,
          kind: "open_failed",
        },
      );
    }
    try {
      if (startupToken !== deferredStartup)
        runSqliteSessionMigrations(this.db, this.dbPath, startupLockTimeoutMs);
    } catch (error) {
      try {
        this.db.close();
      } catch {
        /* 保留原始迁移失败。 */
      }
      throw error;
    }
  }

  static async openStartup(
    options: SqliteSessionStoreOptions = {},
    migrationOptions: AsyncSqliteMigrationOptions = {},
  ): Promise<SqliteSessionStore> {
    // 未迁移的实例只保留在这个工厂内部；所有 Repo/业务只可能拿到 COMMIT 后的连接。
    const store = new SqliteSessionStore(options, deferredStartup);
    try {
      await runSqliteSessionMigrationsAsync(store.db, store.dbPath, migrationOptions);
      return store;
    } catch (error) {
      // close 也可能因 IO 失败；迁移的原始 cause 才是用户应处理的原因。
      try {
        store.close();
      } catch {
        /* 保留原始迁移失败。 */
      }
      throw error;
    }
  }

  getDatabasePath(): string {
    return this.dbPath;
  }

  async recoverLegacySessions(plan: LegacySessionRecoveryPlan): Promise<void> {
    await recoverLegacySessions(this.db, this.dbPath, plan);
  }

  close(): void {
    clearSelectionContextCache(this.db);
    optimizeSqliteSessionDatabase(this.db);
    this.db.close();
  }

  private throwBeforeWrite(): void {
    maybeThrowStorageFsFault({ operation: "sqliteRun", path: this.dbPath });
  }

  private maybeThrowForkCommitFault(stage: ForkCommitFaultStage): void {
    if (this.forkCommitFaultAt === stage) {
      throw new Error(`injected fork commit fault: ${stage}`);
    }
  }

  async createSession(input: CreateSessionInput): Promise<SessionInfo> {
    this.throwBeforeWrite();
    if (!input.initialEntries?.length) return sessionRepository.createSession(this.db, input);
    this.db.exec("begin immediate");
    try {
      const session = sessionRepository.createSession(this.db, input);
      for (const entry of input.initialEntries) {
        if (entry.sessionID !== input.id)
          throw new Error("Initial entry must belong to the created session");
        sessionEntryRepository.saveSessionEntry(this.db, entry);
      }
      this.db.exec("commit");
      return session;
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }

  async updateSession(input: UpdateSessionInput): Promise<SessionInfo> {
    this.throwBeforeWrite();
    return sessionRepository.updateSession(this.db, input);
  }

  async getSession(sessionID: SessionId): Promise<SessionInfo | null> {
    return sessionRepository.getSession(this.db, sessionID);
  }

  async listSessions(input: ListSessionsInput = {}): Promise<SessionInfo[]> {
    return sessionRepository.listSessions(this.db, input);
  }
  declare discoverSessionHistory: StoreMethods<
    typeof historyDiscoveryMethods
  >["discoverSessionHistory"];

  async claimLegacySessionWorkspace(input: ClaimLegacySessionWorkspaceInput): Promise<number> {
    this.throwBeforeWrite();
    return sessionRepository.claimLegacySessionWorkspace(this.db, input);
  }

  async repairLegacyRemoteSessionWorkspace(
    input: RepairLegacyRemoteSessionWorkspaceInput,
  ): Promise<boolean> {
    this.throwBeforeWrite();
    return sessionRepository.repairLegacyRemoteSessionWorkspace(this.db, input);
  }

  async repairRemoteSessionPaths(input: RepairRemoteSessionPathsInput): Promise<boolean> {
    this.throwBeforeWrite();
    return sessionRepository.repairRemoteSessionPaths(this.db, input);
  }

  async saveMessage(
    input: MessageInfo,
    copyFrom?: Parameters<SessionStorePort["saveMessage"]>[1],
  ): Promise<void> {
    this.throwBeforeWrite();
    return messageRepository.saveMessage(this.db, input, copyFrom);
  }

  async removeMessage(input: { sessionID: SessionId; messageID: MessageId }): Promise<void> {
    this.throwBeforeWrite();
    return messageRepository.removeMessage(this.db, input);
  }

  async removePart(input: {
    sessionID: SessionId;
    messageID: MessageId;
    partID: PartId;
  }): Promise<void> {
    this.throwBeforeWrite();
    return messageRepository.removePart(this.db, input);
  }

  async messageWithParts(input: {
    sessionID: SessionId;
    messageID: MessageId;
  }): Promise<MessageWithParts | null> {
    return messageRepository.messageWithParts(this.db, input);
  }

  async messages(input: { sessionID: SessionId }): Promise<MessageWithParts[]> {
    return messageRepository.messages(this.db, input);
  }

  declare countMessages: MessagePartMethods["countMessages"];
  declare readMessagePrefix: MessagePartMethods["readMessagePrefix"];
  declare messageInfos: MessagePartMethods["messageInfos"];
  declare messagesByIds: MessagePartMethods["messagesByIds"];
  declare countParts: MessagePartMethods["countParts"];
  declare readCompactionParts: MessagePartMethods["readCompactionParts"];
  declare findMessageIdsWithToolName: MessagePartMethods["findMessageIdsWithToolName"];
  declare readCheckpointFilePaths: MessagePartMethods["readCheckpointFilePaths"];
  declare writeCheckpointFilePaths: MessagePartMethods["writeCheckpointFilePaths"];

  async commitTranscriptSeed(
    input: Parameters<NonNullable<SessionStorePort["commitTranscriptSeed"]>>[0],
  ): Promise<void> {
    this.throwBeforeWrite();
    // 消息、parts 和完成凭据同进退，旧副本通过确定性 ID 原位补齐。
    this.db.exec("begin immediate");
    try {
      const completed = sessionEntryRepository
        .sessionEntries(this.db, { sessionID: input.entry.sessionID, type: input.entry.type })
        .find((row) => row.id === input.entry.id);
      if (completed) {
        // 跨连接同时复制时，事务内再核对归属，避免覆盖另一来源已提交的前缀。
        if (JSON.stringify(completed.data) !== JSON.stringify(input.entry.data))
          throw new Error("Conflicting workflow transcript seed");
      } else {
        for (const message of input.messages) {
          messageRepository.saveMessageSync(this.db, message.info);
          for (const part of message.parts) savePartSync(this.db, part);
        }
        sessionEntryRepository.saveSessionEntry(this.db, input.entry);
      }
      this.db.exec("commit");
    } catch (error) {
      this.db.exec("rollback");
      throw error;
    }
  }

  async readTranscriptSnapshot(
    input: ReadSessionTranscriptSnapshotInput,
  ): Promise<SessionTranscriptSnapshot> {
    return transcriptSnapshotRepository.readTranscriptSnapshot(this.db, input);
  }

  declare readTranscriptWindow: StoreMethods<
    typeof historyDiscoveryMethods
  >["readTranscriptWindow"];
  declare readMemoryReviewEvidence: StoreMethods<
    typeof historyDiscoveryMethods
  >["readMemoryReviewEvidence"];

  async saveSessionEntry(input: SessionEntryInfo): Promise<void> {
    this.throwBeforeWrite();
    return saveSessionEntryWithGoalEvidence(this.db, input);
  }
  declare deleteSessionEntry: SessionInputMethods["deleteSessionEntry"];

  async beginGoalEvidenceExecution(
    input: Parameters<NonNullable<SessionStorePort["beginGoalEvidenceExecution"]>>[0],
  ) {
    this.throwBeforeWrite();
    return beginGoalEvidenceExecution(this.db, input);
  }

  async sessionEntries(input: {
    sessionID: SessionId;
    type?: SessionEntryType | string;
    limit?: number;
  }): Promise<SessionEntryInfo[]> {
    return sessionEntryRepository.sessionEntries(this.db, input);
  }

  // ── session_input 账本──

  declare saveSessionInput: SessionInputMethods["saveSessionInput"];
  declare commitPermissionFullAccess: SessionInputMethods["commitPermissionFullAccess"];
  declare updateSessionInputs: SessionInputMethods["updateSessionInputs"];
  declare promoteSessionInput: SessionInputMethods["promoteSessionInput"];
  declare markSessionInputPromoted: SessionInputMethods["markSessionInputPromoted"];
  declare settleSessionInput: SessionInputMethods["settleSessionInput"];
  declare listSessionInputs: SessionInputMethods["listSessionInputs"];
  declare getSessionInputById: SessionInputMethods["getSessionInputById"];

  async setRevert(input: {
    sessionID: SessionId;
    revert: SessionRevert;
    summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
  }): Promise<void> {
    return sessionRepository.setRevert(this.db, input);
  }

  async clearRevert(sessionID: SessionId): Promise<void> {
    return sessionRepository.clearRevert(this.db, sessionID);
  }

  declare debugMigrationIds: StoreMethods<typeof diagnosticStoreMethods>["debugMigrationIds"];
  declare debugCounts: StoreMethods<typeof diagnosticStoreMethods>["debugCounts"];
}

// 保持既有 class prototype 方法描述符和调用 arity；拆出的职责借用同一实例，不复制连接/缓存。
for (const methods of [
  sessionForkMethods,
  diagnosticStoreMethods,
  sharedContextMethods,
  contextCapsuleMethods,
  sessionTargetMethods,
  auxiliaryStoreMethods,
  worktreeCleanupMethods,
  workspaceCleanupMethods,
  taskCleanupMethods,
  worktreeRebindMethods,
  workflowJournalMethods,
  historyDiscoveryMethods,
  sessionInputMethods,
  messagePartMethods,
]) {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
    Object.defineProperty(SqliteSessionStore.prototype, name, { ...descriptor, enumerable: false });
  }
}
export function createSqliteSessionStore(options: SqliteSessionStoreOptions = {}): SqliteSessionStore {
  return new SqliteSessionStore(options);
}

export function openStartupSqliteSessionStore(
  options: SqliteSessionStoreOptions = {},
): SqliteSessionStore {
  return new SqliteSessionStore(options);
}

export { getDefaultSessionDbPath };
