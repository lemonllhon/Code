// Descriptors & collection (browser-safe)
export { type ServiceDescriptor, createServiceDescriptor } from "#src/di/descriptors.js";
export { ServiceCollection } from "#src/di/collection.js";
export * from "#src/domains/voice-input/contract.js";
export {
  IModelSelectionService,
  IProviderSettingsService,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderSettingsProviderView,
  type ProviderSettingsView,
  type ProviderApiKeyProbeResult,
  type ProviderApiKeyProbeProgress,
  type ProviderApiKeyProbeEvent,
  type ProviderRemoteModelCatalog,
} from "#src/domains/providers/model-provider/providerFacadeServices.js";
export {
  createAccountRequestAuthService,
  type IAccountRequestAuthService,
  type AccountRequestAuthInput,
  type AccountRequestAuthMaterial,
  type AccountRequestAuthResolver,
} from "#src/domains/providers/model-provider/accountRequestAuthService.js";
export { IProviderProvisioningTargetService } from "#src/domains/providers/model-provider/providerProvisioning.js";
export type { ProviderAccountRelayService } from "#src/domains/providers/model-provider/providerAccountRelay.js";
export {
  collectServiceMemoryDiagnostics,
  memoryDiagnosticsRegistry,
  registerMemoryDiagnosticsProvider,
} from "#src/foundation/lifecycle/memoryDiagnostics.js";

// Accessor
export type { IServiceAccessor } from "#src/di/accessor.js";
export {
  ConversationShareServiceError,
  createUnsupportedConversationShareService,
  IConversationShareService,
} from "#src/domains/session/share/conversationShare.js";
export type {
  ConversationShareSelection,
  ConversationSharePublishProgress,
  ConversationShareImportProgress,
  ImportConversationShareInput,
  ImportConversationShareResult,
  ImportedConversationShare,
  ConversationShareServiceErrorKind,
  ConversationShareFailureIssue,
  ConversationShareFailureIssueCode,
  ConversationSharePreflightInput,
  ConversationSharePreflightResult,
  ConversationShareAllowedArtifact,
  ConversationShareTurnPreflightResult,
  PublishTextConversationInput,
} from "#src/domains/session/share/conversationShare.js";
// Conversation share 的具体实现依赖 Node 文件系统，只能从 @lcode/services/node 引入；
// 根入口必须保持 browser-safe，避免 renderer 解析到 node:* 模块。
export {
  createConversationTelemetryService,
  type ConversationTelemetryWorkspaceTarget,
  type IConversationTelemetryService,
} from "#src/domains/session/telemetry/conversationTelemetry.js";

// File service — IFileService is both a type (interface) and value (descriptor)
export { IFileService } from "#src/foundation/file/file.js";
export { IMediaPreviewService } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";
export type { MediaPreviewPreparation } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";

// Git service — IGitService is both a type (interface) and value (descriptor)
export { IGitService } from "#src/domains/workspace-git/git/git.js";
export * from "#src/domains/workspace-git/worktree/contract.js";
export * from "#src/domains/workspace-git/project-execution-set/contract.js";
export * from "#src/domains/runtime-environment/environment/contract.js";
export { IGitCheckpointService } from "#src/domains/workspace-git/git/gitCheckpoint.js";

// Git backup service (LCode 满血版新增)
export type {
  IBackupLifecycleService,
  BackupKind,
  BackupLocation,
  BackupSelection,
  BackupTarget,
  BackupRequest,
  BackupPolicy,
  BackupSnapshot,
  BackupVersion,
  BackupResult,
  BackupState,
  BackupItem,
  BackupReference,
  BackupRestoreRequest,
  BackupRestorePreview,
  BackupRestoreResult,
  BackupCleanupPreview,
} from "#src/domains/settings/backup/contract.js";
export {
  IGitBackupService,
  normalizeGitBackupOssConfig,
  normalizeGitBackupMinioConfig,
  getGitBackupDestinationSelection,
  getSelectedGitBackupProviders,
  getGitBackupAggregateProviders,
  getGitBackupDestinationLocation,
  gitBackupWorkspaceKey,
} from "#src/domains/workspace-git/git-backup/gitBackup.js";
export type {
  GitBackupConfig,
  GitBackupWorkspaceTarget,
  GitBackupOssConfig,
  GitBackupMinioConfig,
  GitBackupProvider,
  GitBackupDestinationConfig,
  GitBackupDestinationSelection,
  GitBackupDestinationStatus,
  GitBackupDestinationResult,
  GitBackupConfigUpdate,
  GitBackupManifest,
  GitBackupStatus,
} from "#src/domains/workspace-git/git-backup/gitBackup.js";

// System service — ISystemService is both a type (interface) and value (descriptor)
export { ISystemService } from "#src/foundation/system/system.js";

// Terminal service — ITerminalService is both a type (interface) and value (descriptor)
export { ITerminalService } from "#src/domains/terminal/terminal.js";
export type { TerminalOutputFrame } from "#src/domains/terminal/terminal.js";

// Setting service — ISettingService is both a type (interface) and value (descriptor)
export { ISettingService } from "#src/domains/settings/app-settings/setting.js";

// Credential service — ICredentialService is both a type (interface) and value (descriptor)
export { ICredentialService } from "#src/domains/providers/credential/credential.js";

// Broadcast service — IBroadcastService is both a type (interface) and value (descriptor)
export { IBroadcastService } from "#src/foundation/broadcast/broadcast.js";

// Onboarding 完成记录服务（本地持久化，后续上传服务器）
export { IOnboardingRecordService } from "#src/domains/settings/onboarding/onboardingRecord.js";
export type {
  CreateOnboardingRecordServiceOptions,
  OnboardingRecordServiceFactory,
} from "#src/domains/settings/onboarding/onboardingRecord.js";
// 这里只能导出 descriptor 和类型。根 index 会被 renderer 经 value import 拉进浏览器包，
// 若 value 导出 createOnboardingRecordService，会连带 fs/atomicFileUtils → @lcode/shared/node →
// node:timers/promises 整条 Node 链进浏览器，模块加载直接抛错导致整个应用黑屏。
// 工厂函数由 host 侧（node.ts）与测试从实现文件路径直接导入，与 createSettingService 同惯例。
export type {
  BroadcastClaimAcquireResult,
  BroadcastClaimLease,
  BroadcastMessage,
} from "#src/foundation/broadcast/broadcast.js";

// LCode task wrapper service — task 列表/置顶/归档等 app 侧包装状态入口。
export { ILCodeTaskService } from "#src/domains/session/task-index/lcodeTaskService.js";
export type {
  LCodeArchivedTaskDeletionResult,
  LCodeModelTrajectory,
  LCodeModelTrajectoryCallSource,
  LCodeModelTrajectoryCallSourceKind,
  LCodeModelTrajectoryContentPart,
  LCodeModelTrajectoryMessage,
  LCodeModelTrajectoryRecord,
  LCodeModelTrajectoryUsage,
  LCodeTaskListKind,
  LCodeTaskListQuery,
  LCodeTaskListResult,
  LCodeTaskListSortBy,
  LCodeTaskListWorkspaceScope,
  LCodeTaskReadyOutcome,
  LCodeGroupedTaskRef,
  LCodeGroupedTaskView,
  LCodeGroupedTaskViewNode,
  LCodeGroupedTaskViewOrderInput,
  LCodeGroupedTaskViewQuery,
  LCodeGroupedTaskViewStructure,
  LCodeGroupedTaskViewStructureMember,
  LCodeGroupedTaskViewStructureTopOrder,
  LCodeGroupedTaskViewTopLevelNodeRef,
  LCodeTaskGroup,
  LCodeTaskGroupColor,
} from "#src/domains/session/task-index/lcodeTaskService.js";
export type { LCodeTaskListItem } from "#src/domains/session/task-index/lcodeTaskListTypes.js";

export { IWindowControllerService } from "#src/domains/desktop-integration/window-controller/windowController.js";
export { IWindowWorkspaceService } from "#src/domains/desktop-integration/window-controller/windowWorkspace.js";
export type {
  WindowHostControllerFrame,
  WindowHostControllerMutation,
  WindowHostControllerTaskListItem,
  WindowHostControllerTaskListResult,
} from "#src/domains/desktop-integration/window-controller/windowController.js";

// LCode agent service — ILCodeAgentService is both a type (interface) and value (descriptor)
export {
  ILCodeAgentService,
  type LCodeAgentLocalRuntimeChildProcesses,
  LCODE_AGENT_RUNTIME_UNAVAILABLE_CODE,
} from "#src/domains/session/agent-host/lcodeAgent.js";
export {
  isLCodeAgentMcpStatusModeUnsupportedError,
  LCODE_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE,
  LCodeAgentMcpStatusModeUnsupportedError,
} from "#src/domains/session/agent-host/lcodeAgentErrors.js";
export {
  createLCodeAgentConnectionScope,
  readTrustedLCodeAgentV4Connection,
} from "#src/domains/session/agent-host/lcodeAgentConnectionScope.js";
export type {
  LCodeAgentConnectionScope,
  LCodeAgentV4ClientMode,
  LCodeAgentV4ConnectionContext,
} from "#src/domains/session/agent-host/lcodeAgentConnectionScope.js";
export type {
  LCodeAgentAttachmentBeginParams,
  LCodeAgentAttachmentChunkParams,
  LCodeAgentAttachmentTerminalParams,
  LCodeAgentCreateSessionParams,
  LCodeAgentCuaPermissionObservation,
  LCodeAgentInitializeResult,
  LCodeAgentStorageStartupSnapshot,
  LCodeAgentRuntimeLifecycleEvent,
  LCodeAgentRuntimePolicy,
  LCodeAgentReadSessionParams,
  LCodeAgentResumeSessionParams,
  LCodeAgentRunAutomationNowResult,
  LCodeAgentSavedWorkflowTarget,
  LCodeAgentSendPromptParams,
  LCodeAgentServiceEvent,
  LCodeAgentSessionSubscribeParams,
  LCodeAgentSessionTarget,
  LCodeAgentSetModeParams,
  LCodeAgentSetModelParams,
  LCodeAgentSetThoughtLevelParams,
  LCodeAgentWorkspaceTarget,
} from "#src/domains/session/agent-host/lcodeAgent.js";

// LCode session service — app-facing session facade without LCode Agent naming.
export { ILCodeSessionService } from "#src/domains/session/session-rpc/lcodeSession.js";
export type {
  LCodeSessionCreateParams,
  LCodeSessionEventsParams,
  LCodeSessionInitializeResult,
  LCodeSessionListParams,
  LCodeSessionMessagesParams,
  LCodeSessionReadParams,
  LCodeSessionResumeParams,
  LCodeSessionServiceEvent,
  LCodeSessionSetModeParams,
  LCodeSessionSetModelParams,
  LCodeSessionSetThoughtLevelParams,
  LCodeSessionSubscribeParams,
  LCodeTaskTarget,
  LCodeSessionWorkspaceTarget,
} from "#src/domains/session/session-rpc/lcodeSession.js";

// Hooks service — IHooksService is both a type (interface) and value (descriptor).
export { IHooksService } from "#src/domains/extensions/hooks/hooks.js";

// Memory service — IMemoryService is both a type (interface) and value (descriptor).
export {
  IMemoryService,
  PROJECT_MEMORY_FILE_CHANGED_ERROR_CODE,
  PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED_ERROR_CODE,
} from "#src/domains/session/memory/memory.js";
export type {
  ProjectMemoryFileSummary,
  ProjectMemoryWorkspaceSummary,
} from "#src/domains/session/memory/memory.js";

export type { SessionRealtimePort } from "#src/domains/session/task-index/sessionRealtimePort.js";

// FileWatcher service — IFileWatcherService is both a type (interface) and value (descriptor)
export { IFileWatcherService } from "#src/foundation/file-watcher/fileWatcher.js";

// OAuth service — IOAuthService is both a type (interface) and value (descriptor)
export { IOAuthService } from "#src/domains/providers/oauth/oauth.js";

// UsageStats service — IUsageStatsService is both a type (interface) and value (descriptor)
export { IUsageStatsService } from "#src/domains/session/usage-stats/usageStats.js";

// Storage（资源管理器「存储」tab）：数据类型在 @lcode/shared；这里只导出服务接口与卷分组纯函数
export type { IStorageService } from "#src/domains/settings/storage/contract.js";

export { IApplicationConfigService } from "#src/domains/settings/application-config/applicationConfig.js";
export {
  IClientScenesService,
  type ClientSceneConfig,
  type ClientSceneItem,
  type ClientSceneOption,
  type ClientSceneResponseBody,
  type ClientScenesResponse,
} from "#src/domains/settings/client-scenes/clientScenes.js";
export { isValidCronExpr } from "#src/domains/session/task-index/automationCronValidation.js";
// 闲时任务管理服务（与 automation 服务面独立）；接口/描述符 browser-safe。
// Skills service — ISkillsService is both a type (interface) and value (descriptor)
export { ISkillsService } from "#src/domains/extensions/skills/skills.js";
export { ISkillSyncService } from "#src/domains/extensions/skill-sync/skillSync.js";
export { IMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSync.js";
export { IPluginSyncService } from "#src/domains/extensions/plugin-sync/pluginSync.js";
export {
  ICuaPermissionService,
  type CuaAssistantCapabilities,
  type CuaConfirmedTargetReadResult,
  type CuaPermissionState,
  type CuaPermissionRestartOptions,
  type CuaPermissionStatus,
  type CuaPermissionStatusQueryOptions,
  type CuaPermissionStatusResult,
  type CuaPermissionStatusUnavailable,
  type CuaTargetWindowListResult,
  type CuaTargetWindowSummary,
  isCuaPermissionStatusAvailable,
} from "#src/domains/desktop-integration/cua-permission-broker/cuaPermissionService.js";
export {
  ICuaPipSessionService,
  type CuaPipSessionService,
} from "#src/domains/desktop-integration/cua-permission-broker/cuaPipSession.js";

// Plugins service — IPluginsService is both a type (interface) and value (descriptor)
export { IPluginsService } from "#src/domains/extensions/plugins/plugins.js";
// 设置页插件管理薄服务（UI 平台能力面不再直触 lcodeAgentService）
export { IPluginManagementService } from "#src/domains/extensions/plugins/pluginManagement.js";

// Subagents service — ISubagentsService is both a type (interface) and value (descriptor)
export { ISubagentsService } from "#src/domains/extensions/subagents/subagents.js";

// Commands service — ICommandsService is both a type (interface) and value (descriptor)
export { ICommandsService } from "#src/domains/extensions/commands/commands.js";

export { ISettingsSyncService } from "#src/domains/settings/settings-sync/settingsSync.js";

export { IFeedbackService } from "#src/domains/desktop-integration/feedback/feedback.js";
export type { FeedbackUploadProgress } from "#src/domains/desktop-integration/feedback/feedback.js";
export { IPromptAttachmentTransferService } from "#src/domains/session/attachments/promptAttachmentTransfer.js";
export type {
  PromptAttachmentStageParams,
  PromptAttachmentStageResult,
  PromptAttachmentTransferPhase,
  PromptAttachmentTransferProgress,
} from "#src/domains/session/attachments/promptAttachmentTransfer.js";
export type {
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackDeviceInfo,
  FeedbackListQuery,
  FeedbackListResult,
  FeedbackReporter,
  FeedbackTicketDetail,
  FeedbackTicketFramework,
  FeedbackTicketModule,
  FeedbackTicketSeverity,
  FeedbackTicketStatus,
  FeedbackTicketSummary,
  FeedbackTicketType,
} from "@lcode/shared";
export { IClientConfigService } from "#src/domains/settings/client-config/clientConfig.js";
export * from "#src/domains/providers/model-provider/providerAccountService.js";
export { ISidebarOrganizationService } from "#src/domains/workspace-git/sidebar-organization/contract.js";
export { IGitManagementService } from "#src/domains/workspace-git/git-management/contract.js";
export { ITeamChatService } from "#src/domains/session/team-chat/contract.js";
