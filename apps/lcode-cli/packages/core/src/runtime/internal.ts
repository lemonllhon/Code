import { PermissionService, ToolScheduler } from "./deps.js";
import type {
  Logger,
  ModelSelection,
  EventReducer,
  MessageId,
  TurnId,
  ModelToolContract,
  PermissionBrokerPort,
  SessionEventSink,
  SessionEventStorePort,
  SessionId,
  SessionMailboxPort,
  SessionStorePort,
  ContextSourcePort,
  ContextSourceSnapshot,
  ExecutionPort,
  FileSystemPort,
  HookRunner,
  ImageProcessorPort,
  PdfDocumentPort,
  VideoProcessorPort,
  McpConnectionSnapshot,
  SkillLoadOutcome,
  SkillPort,
  McpPort,
  DynamicWorkflowRunPort,
  ModelCatalogPort,
  SubagentPort,
  ToolArtifactStorePort,
  TraceContext,
  MessageHistory,
  ReadFileStateMap,
  ToolExecutor,
  ToolRegistry,
  ContextBuilder,
  ContextBuildResult,
} from "./deps.js";
import type {
  ActiveTurnSteeringState,
  ActiveTurnStartReservation,
  ActiveForegroundExecutionState,
  ForegroundPromotionLeaseState,
  AgentRuntimeConfig,
  AgentRuntimeDeps,
  BackgroundTaskNotificationSealReason,
  PendingModelChangeTimeline,
  ProviderRuntimeHeadersPort,
  MainTurnCacheHitAggregate,
  RuntimeTurnFileChangeMap,
} from "./types.js";
import type { RuntimeCommandQueue } from "./command-queue.js";
import type { RuntimeTaskRegistry } from "../runtime-task/registry.js";
import type { AgentRuntimeCoreMethods } from "./internal-methods.js";
import type { AgentRuntimeTurnMethods } from "./internal-turn-methods.js";
import type { AgentRuntimeHookMethods } from "./internal-hook-methods.js";
import type { ProjectMemoryExtractionScheduler } from "./helpers/project-memory-extraction.js";
import type { ProjectMemoryRecallIndex } from "../memory/recall/index.js";
import type { RuntimeTelemetryFacade } from "../telemetry/runtime-telemetry.js";
import type { WorkspaceHookRuntimeAdmissionPort } from "../hooks/workspace-hook-runtime-admission.js";
import type { ExecutionFailoverState } from "@lcode/shared/lcode-protocol-v4";
import type {
  ExecutionFailoverRegistration,
  ExecutionFailoverDormantIntent,
  ExecutionFailoverLineageLease,
  ExecutionFailoverPolicyPort,
  ExecutionFailoverScope,
  ExecutionFailoverScopeLifetime,
} from "./methods/model-failover-policy.js";

export interface AgentRuntimeInternal
  extends AgentRuntimeCoreMethods, AgentRuntimeTurnMethods, AgentRuntimeHookMethods {
  sessionId: SessionId;
  turnNumber: number;
  config: AgentRuntimeConfig;
  permissionService: PermissionService;
  permissionBroker: PermissionBrokerPort;
  toolScheduler: ToolScheduler;
  eventReducer: EventReducer;
  eventStore: SessionEventStorePort;
  rootTraceContext: TraceContext;
  appVersion: string;
  logger?: Logger;
  onExecutionWaitHeartbeat?: () => void;
  eventSinks: Set<SessionEventSink>;
  now: () => Date;
  isRemoteWorkspace: () => boolean;
  registry: ToolRegistry;
  executor: ToolExecutor;
  hookRunner?: HookRunner;
  workspaceHookAdmission?: WorkspaceHookRuntimeAdmissionPort;
  modelFactory: AgentRuntimeDeps["modelFactory"];
  failoverModelFactory: AgentRuntimeDeps["modelFactory"];
  executionFailoverPolicyPort: ExecutionFailoverPolicyPort;
  executionFailoverScope?: ExecutionFailoverScope;
  executionFailoverScopeLifetime: ExecutionFailoverScopeLifetime;
  executionFailoverScopeRetained: boolean;
  executionFailoverSelectionSink?: AgentRuntimeDeps["executionFailoverSelectionSink"];
  executionFailoverState?: ExecutionFailoverState;
  executionFailoverRevision: number;
  executionFailoverMutation: Promise<void>;
  executionFailoverRegistrations: Map<string, ExecutionFailoverRegistration>;
  executionFailoverLineageLeases: Map<string, ExecutionFailoverLineageLease>;
  executionFailoverDormantIntents: Map<string, ExecutionFailoverDormantIntent>;
  modelIoDir?: string;
  providerRuntimeHeadersPort?: ProviderRuntimeHeadersPort;
  browserControlPort?: AgentRuntimeDeps["browserControlPort"];
  checkoutExecutionPort?: AgentRuntimeDeps["checkoutExecutionPort"];
  resolveGitContext?: AgentRuntimeDeps["resolveGitContext"];
  resolveGitAccount?: AgentRuntimeDeps["resolveGitAccount"];
  resolveSessionShellSelection?: AgentRuntimeDeps["resolveSessionShellSelection"];
  resolveSessionProviderPolicy?: AgentRuntimeDeps["resolveSessionProviderPolicy"];
  sessionShellPreparationRevision: number;
  modelRequestAdmission?: AgentRuntimeDeps["modelRequestAdmission"];
  subagentModelRequestAdmission?: AgentRuntimeDeps["subagentModelRequestAdmission"];
  toolOperationAdmission?: AgentRuntimeDeps["toolOperationAdmission"];
  sessionModelSelection: ModelSelection | undefined;
  messageHistory: MessageHistory;
  readFileState: ReadFileStateMap;
  workspaceReadStates: Map<string, ReadFileStateMap>;
  /** 子代理只读观察索引：与 readFileState 严格隔离，绝不满足编辑新鲜度校验。 */
  subagentEvidenceIndex: import("../subagent/evidence-summary.js").SubagentEvidenceIndex;
  cachedTools: ModelToolContract[] | null;
  contextBuilder: ContextBuilder | null;
  contextInitialized: boolean;
  contextSourceSnapshot?: ContextSourceSnapshot;
  latestContextBuildResult?: ContextBuildResult;
  memoryRoot?: string;
  memoryRootPreparation?: Promise<string | undefined>;
  memoryIndexContent?: string;
  projectMemoryRecallIndex?: ProjectMemoryRecallIndex;
  memoryExtractionScheduler?: ProjectMemoryExtractionScheduler;
  /** 会话级已屏蔽的记忆召回文件名集合（相对 memoryRoot 的归一化 POSIX 路径）。 */
  mutedMemoryFilenames?: Set<string>;
  mutedMemoryRecallLoaded?: boolean;
  mutedMemoryRecallDirty?: boolean;
  contextSourcePort?: ContextSourcePort;
  skillPort?: SkillPort;
  mcpPort?: McpPort;
  mcpStartupPromise?: Promise<McpConnectionSnapshot>;
  residencyBlockingWorkCount: number;
  backgroundCompactWorkCount: number;
  pendingSessionStoreDependentCloseWork: Set<Promise<void>>;
  mcpInitialized: boolean;
  mcpToolsRegistered: boolean;
  subagentPort?: SubagentPort;
  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  modelCatalogPort?: ModelCatalogPort;
  runtimeTaskRegistry: RuntimeTaskRegistry;
  branchGeneration: number;
  backgroundCompact?: import("./methods/compact-background.js").RuntimeBackgroundCompact;
  backgroundCompactIdle?: import("./methods/compact-background-idle.js").BackgroundCompactIdle;
  nativeCompactFallbackRequired?: boolean;
  latestMainRequestTools?: {
    modelKey: string;
    tools: ModelToolContract[];
    promptInstruction?: import("@lcode/shared").PromptRunInstruction | null;
    selection?: ModelSelection;
  };
  artifactStore?: ToolArtifactStorePort;
  executionPort?: ExecutionPort;
  fileSystemPort?: FileSystemPort;
  inheritedProjectContext?: import("@lcode/shared").ProjectContextSnapshot;
  resumeProjectContext?: import("@lcode/shared").ProjectContextSnapshot;
  resolveProjectToolScope?: import("../tool/executor/types.js").ToolExecutorOptions["resolveProjectToolScope"];
  lspPort?: AgentRuntimeDeps["lspPort"];
  projectLspAvailable?: boolean;
  probeProjectLsp?: (
    snapshot: import("@lcode/shared").ProjectContextSnapshot,
    signal: AbortSignal,
  ) => Promise<boolean>;
  projectContextForTools?: import("@lcode/shared").ProjectContextSnapshot;
  turnDirectoryInstructions?: import("./methods/turn-directory-instructions.js").TurnDirectoryInstructions;
  imageProcessorPort?: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  videoProcessorPort?: VideoProcessorPort;
  skillLoadOutcome?: SkillLoadOutcome;
  workingDirectory: string;
  workspaceRoot: string;
  sessionStore?: SessionStorePort;
  sessionMailboxPort?: SessionMailboxPort;
  sessionPersisted: boolean;
  needsPlanModeExitReminder: boolean;
  latestConversationMessageId?: MessageId;
  latestAssistantMessageId?: MessageId;
  latestAssistantTurnId?: TurnId;
  mainTurnCacheHitAggregate: MainTurnCacheHitAggregate;
  currentTurnFileChanges: RuntimeTurnFileChangeMap;
  lastAssistantCompletedAtMs?: number;
  lastEmittedLocalDate?: string;
  autoCompactConsecutiveFailures: number;
  runtimeCommandQueue: RuntimeCommandQueue;
  runtimeCommandDrainActive: boolean;
  activeForegroundExecution?: ActiveForegroundExecutionState;
  foregroundPromotionLease?: ForegroundPromotionLeaseState;
  activeTurn?: ActiveTurnSteeringState;
  activeTurnStartReservation?: ActiveTurnStartReservation;
  pendingInputSequence: number;
  pendingInputReservations: Map<string, string>;
  permissionFullAccessPending?: boolean;
  pendingInputDrains?: number;
  lastPermissionGrantId?: string;
  lastPermissionGrantMode?: import("@lcode/contracts").SessionPermissionMode;
  queueAutoDrain: boolean;
  queueExternalDrainActive: boolean;
  shuttingDown: boolean;
  backgroundTaskNotificationsSealed: boolean;
  backgroundTaskNotificationSealReason?: BackgroundTaskNotificationSealReason;
  pendingModelChangeTimeline?: PendingModelChangeTimeline;
  sessionStartHookRan: boolean;
  sessionTitleGenerationAttempted: boolean;
  agentTelemetry: RuntimeTelemetryFacade;
}
