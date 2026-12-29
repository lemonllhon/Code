import {
  AccountProviderService,
  createAccountProviderConfigResolver,
  hasPersonalProviderState,
} from "@lcode/provider";
import {
  ownsServiceResource,
  takeServiceResourceDisposers,
} from "#src/foundation/lifecycle/serviceResourceLifecycle.js";
import {
  runServiceShutdown,
  type ServiceShutdown,
} from "#src/foundation/lifecycle/serviceShutdown.js";
export { getPendingServiceDisposals } from "#src/foundation/lifecycle/serviceShutdown.js";
export {
  registerBorrowedServiceResources,
  registerServiceResourceDisposer,
  disposeResourceSteps,
} from "#src/foundation/lifecycle/serviceResourceLifecycle.js";
import { createProjectPromptResolver } from "#src/domains/session/agent-host/projectPromptHost.js";
import { registerVoiceInputOwner } from "#src/di/voiceInputAttachment.js";
import { createVoiceInputHost } from "#src/domains/voice-input/service.js";
export { attachVoiceInput } from "#src/di/voiceInputAttachment.js";
export {
  attachProjectPromptSettingsRelay,
  createProjectPromptSettingsRelay,
  PROJECT_PROMPT_SETTINGS_CHANNEL,
  type ProjectPromptSettingsRelay,
} from "#src/domains/session/agent-host/projectPromptHost.js";
export {
  installProjectNativeRoutingOwner,
  prepareNativeProjectContext,
  getProjectNativeRoutingOwner,
} from "#src/domains/session/agent-host/projectNativeOwner.js";
/* eslint-disable max-lines -- host process 服务注册和启动装配需要集中维护，拆散后会更难追踪依赖注入顺序 */
// Node.js service implementations — NOT safe to import in browser code
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  createNodeProviderRuntimePathEnv,
  NodeModelSelectionConfigRepository,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
} from "@lcode/provider-node";
import { getAppConfigDir as resolveAppConfigDir } from "#src/foundation/paths.js";
import { RemoteProviderAccounts } from "#src/domains/providers/model-provider/remoteProviderAccounts.js";
import { drainProviderServiceResources } from "#src/domains/providers/model-provider/providerServiceShutdown.js";
import { createProviderAccountRelaySource } from "#src/domains/providers/model-provider/providerAccountRelaySource.js";
import {
  createDesktopApiKeyRelay,
  prepareRemoteApiRelayTarget,
} from "#src/domains/providers/model-provider/desktopApiKeyRelay.js";
import type { ProviderAccountRelayService } from "#src/domains/providers/model-provider/providerAccountRelay.js";
import { IWorktreeService } from "#src/domains/workspace-git/worktree/contract.js";
import { IProjectExecutionSetService } from "#src/domains/workspace-git/project-execution-set/contract.js";
import {
  createProjectExecutionSetService,
  createPublicProjectExecutionSetService,
} from "#src/domains/workspace-git/project-execution-set/node.js";
import {
  createWorktreeService,
  createCheckoutCoordinator,
  createPublicWorktreeService,
} from "#src/domains/workspace-git/worktree/node.js";
import { IRuntimeEnvironmentService } from "#src/domains/runtime-environment/environment/contract.js";
import {
  createRuntimeEnvironmentHost,
  createPublicRuntimeEnvironmentService,
  createWorktreeRuntimePorts,
  prepareBoundRuntime,
  createRuntimeTerminalEnvironment,
} from "#src/domains/runtime-environment/environment/node.js";
export { createPublicRuntimeEnvironmentService } from "#src/domains/runtime-environment/environment/node.js";
import { coordinateGitCheckoutWrites } from "#src/domains/workspace-git/git/gitCheckoutCoordination.js";
import { createGitManagementService } from "#src/domains/workspace-git/git-management/gitManagementService.js";
import { createManagedGitCommand } from "#src/domains/workspace-git/git-management/managedGitCommand.js";
import { withGitAuthenticationScope } from "#src/domains/workspace-git/git-management/gitAuthenticationScope.js";
import { createHostGitCredentialResolver } from "#src/domains/workspace-git/git-management/gitCredentialHost.js";
import { createHostGitContextProvider } from "#src/domains/workspace-git/git-management/gitContextHost.js";
import { createHostGitAccountOperator } from "#src/domains/workspace-git/git-management/gitAccountHost.js";
import { IGitManagementService } from "#src/domains/workspace-git/git-management/contract.js";
export {
  createWorktreeService,
  createCheckoutCoordinator,
} from "#src/domains/workspace-git/worktree/node.js";

export {
  materializeLCodeBuiltinProviderConfig,
  LCODE_BUILTIN_PROVIDER_CONFIG_FILE_ENV,
} from "@lcode/provider-node";

export { createFileService } from "#src/foundation/file/fileService.js";
export { createGitBackupService } from "#src/domains/workspace-git/git-backup/gitBackupService.js";
export {
  attributeHostProcessTree,
  createProcessResourceSampler,
  createProcessResourceTableReader,
  type HostResourceUsageAgent,
  type ProcessResourceSample,
  type ProcessResourceSampler,
} from "#src/foundation/process/processResourceSampler.js";
export { createMediaPreviewService } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";
export type { CreateFileServiceOptions } from "#src/foundation/file/fileService.js";
export {
  defaultWorkspaceFileSearchFilter,
  type WorkspaceFileSearchDecision,
  type WorkspaceFileSearchEntry,
  type WorkspaceFileSearchFilter,
} from "#src/foundation/file/workspaceFileMentionFilter.js";
export {
  createFsFaultInjector,
  getProcessFsFaultInjector,
  maybeThrowInjectedFsFault,
  parseFsFaultRulesFromEnvValue,
  resetProcessFsFaultInjectorForTests,
  setFsFaultInjectorForTests,
  LCODE_E2E_FS_FAULTS_ALLOW_ENV,
  LCODE_E2E_FS_FAULTS_ENV,
} from "#src/foundation/fs/fsFaultInjection.js";
export type {
  FsFaultCheckInput,
  FsFaultHit,
  FsFaultInjector,
  FsFaultOperation,
  FsFaultRuleConfig,
  InjectedFsFaultError,
} from "#src/foundation/fs/fsFaultInjection.js";
export {
  setDataBaseDir,
  getDataBaseDir,
  getLCodeDataRootDir,
  getConversationWorkspaceDir,
  getAppConfigDir,
  getExportLogStageDir,
  getExportLogDir,
  getFeedbackRootDir,
  getFeedbackAttachmentDir,
  getFeedbackLogArchiveDir,
  getGitCheckpointIndexRootDir,
  copyDataDirectory,
  validateDataBaseDirTarget,
  LCODE_WINDOWS_APP_INSTALL_DIR_ENV,
} from "#src/foundation/paths.js";
export { createGitService } from "#src/domains/workspace-git/git/gitService.js";
export { GitCommitMessageGenerator } from "#src/domains/workspace-git/git/gitCommitMessageGenerator.js";
export { createGitCheckpointService } from "#src/domains/workspace-git/git/gitCheckpointService.js";
export { createSystemService } from "#src/foundation/system/systemService.js";
export { listSSHConfigAliasesFromLocalConfig } from "#src/foundation/system/sshConfigAlias.js";
export { createTerminalService } from "#src/domains/terminal/terminalService.js";
export { createLspSettings } from "#src/domains/settings/app-settings/lspSettings.js";
export { getLocalLspConnections } from "#src/domains/session/agent-host/lspConnections.js";
export { createSettingService } from "#src/domains/settings/app-settings/settingService.js";
export { createCredentialService } from "#src/domains/providers/credential/credentialService.js";
export { createBroadcastService } from "#src/foundation/broadcast/broadcastService.js";
export { createLCodeAgentService, createSettingServiceWithMigrations };
export { createLCodeTaskServiceAdapter } from "#src/domains/session/agent-host/lcodeTaskServiceAdapter.js";
export { createLCodeSessionService } from "#src/domains/session/session-rpc/lcodeSessionService.js";
export {
  resolveDefaultLCodeAgentCommand,
  LCodeAgentProcessManager,
} from "#src/domains/session/agent-host/lcodeAgentProcessManager.js";
export type {
  LCodeAgentCommand,
  LCodeAgentCommandResolver,
  LCodeAgentCommandResolverContext,
  LCodeAgentProcessManagerOptions,
} from "#src/domains/session/agent-host/lcodeAgentProcessManager.js";
export { LCodeProtocolClient } from "#src/domains/session/agent-host/lcodeProtocolClient.js";
export type { LCodeProtocolTransport } from "#src/domains/session/agent-host/lcodeProtocolTransport.js";
export { LCodeStdioTransport } from "#src/domains/session/agent-host/lcodeStdioTransport.js";
export {
  getLCodeStdioTapDevLogDir,
  readLCodeStdioTapDevState,
  setLCodeStdioTapDevEnabled,
} from "#src/domains/session/agent-host/lcodeStdioTapDevConfig.js";
export type { LCodeStdioTapDevState } from "@lcode/shared";
export {
  createCuaHelperInstaller,
  requestHelperAccessibilityPermissionViaLaunchServices,
  requestHelperScreenRecordingPermissionViaLaunchServices,
} from "#src/domains/desktop-integration/cua-permission-broker/index.js";
export {
  canonicalizeCuaHelperInstallerOptions,
  createCanonicalCuaHelperInstaller,
  normalizeCuaHelperArch,
  normalizeCuaHelperArchs,
} from "#src/domains/desktop-integration/cua-permission-broker/cuaHelperInstaller.js";
export type {
  CuaHelperInstaller,
  CuaHelperInstallerOptions,
} from "#src/domains/desktop-integration/cua-permission-broker/index.js";
export { createFileWatcherService } from "#src/foundation/file-watcher/fileWatcherService.js";
export { createOAuthService } from "#src/domains/providers/oauth/oauthService.js";
export { OAuthCredentialRepo } from "#src/domains/providers/oauth/repo/oauthCredentialRepo.js";
export { ensureDeviceMid } from "#src/foundation/device/deviceMid.js";
export type { EnsureDeviceMidOptions } from "#src/foundation/device/deviceMid.js";
export {
  createTelemetryCore,
  ensureTelemetryDeviceMid,
} from "#src/foundation/telemetry/telemetryCore.js";
export type { EnsureTelemetryDeviceMidOptions } from "#src/foundation/telemetry/telemetryCore.js";
export type { AccountRequestAuthResolver } from "#src/domains/providers/model-provider/accountProviderRequestAuthService.js";
export { createAccountProviderCredentialStore } from "#src/domains/providers/model-provider/accountProviderCredentialStore.js";
export type {
  AccountProviderCredentialStore,
  AccountProviderCredentialStoreOptions,
} from "#src/domains/providers/model-provider/accountProviderCredentialStore.js";
export { importLegacyPersonalProviderConfig } from "#src/domains/providers/model-provider/legacyPersonalProviderConfigImporter.js";
export { bindAccountProviderInvalidation } from "#src/domains/providers/model-provider/accountProviderInvalidation.js";
export {
  createProviderConfigRuntime,
  ProviderConfigRuntime,
} from "#src/domains/providers/model-provider/providerConfigRuntime.js";
export type { ProviderConfigRuntimeOptions } from "#src/domains/providers/model-provider/providerConfigRuntime.js";
export {
  createProviderRuntime,
  createProviderRuntimeFromConfigRuntime,
  EmptyAccountProviderConfigSource,
  ProviderRuntime,
} from "#src/domains/providers/model-provider/providerRuntime.js";
export type {
  ProviderRuntimeDependencies,
  ProviderRuntimeOptions,
} from "#src/domains/providers/model-provider/providerRuntime.js";
export {
  createProviderProvisioningSource,
  listProviderProvisioningCredentialKeys,
  resolveCredentialFilePath,
  type ProviderProvisioningSource,
  type ProviderProvisioningSourceOptions,
} from "#src/domains/providers/model-provider/providerProvisioningSource.js";
export {
  createProviderProvisioningTarget,
  type ProviderProvisioningTargetOptions,
} from "#src/domains/providers/model-provider/providerProvisioningTarget.js";
export {
  createModelSelectionService,
  createProviderSettingsService,
  IModelSelectionService,
  IProviderSettingsService,
} from "#src/domains/providers/model-provider/providerFacadeServices.js";
export { createAccountRequestAuthService } from "#src/domains/providers/model-provider/accountRequestAuthService.js";
export type { IAccountRequestAuthService } from "#src/domains/providers/model-provider/accountRequestAuthService.js";
export { createUsageStatsService } from "#src/domains/session/usage-stats/usageStatsService.js";
// Storage：service 与 adapters 工厂；desktop host 负责组装（Worker runner 在 desktop 包内）
export { createStorageService } from "#src/domains/settings/storage/app/storageService.js";
export { createRuntimePackageCacheCleaner } from "#src/domains/runtime-environment/environment/node.js";
export type {
  FsCleanerPort as StorageFsCleanerPort,
  RootsResolverPort as StorageRootsResolverPort,
  ScanRunnerPort as StorageScanRunnerPort,
  StorageScanProgress,
  StorageScanRunRequest,
} from "#src/domains/settings/storage/app/ports.js";
export { createFsStorageCleaner } from "#src/domains/settings/storage/adapters/fsCleaner.js";
export {
  createStorageRootsResolver,
  resolveStorageRoots,
} from "#src/domains/settings/storage/adapters/rootsResolver.js";
export { createFsVolumeProbe } from "#src/domains/settings/storage/adapters/volumeProbe.js";
export { runStorageScan } from "#src/domains/settings/storage/adapters/inProcessScanRunner.js";
export { createApplicationConfigService } from "#src/domains/settings/application-config/applicationConfigService.js";
export { createClientConfigService } from "#src/domains/settings/client-config/clientConfigService.js";
export { createClientScenesService } from "#src/domains/settings/client-scenes/clientScenesService.js";
export { createSkillsService } from "#src/domains/extensions/skills/skillsService.js";
export { createSkillSyncService } from "#src/domains/extensions/skill-sync/skillSyncService.js";
export { createMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSyncService.js";
export { createPluginSyncService } from "#src/domains/extensions/plugin-sync/pluginSyncService.js";
export { createPluginsService } from "#src/domains/extensions/plugins/pluginsService.js";
export { createPluginManagementService } from "#src/domains/extensions/plugins/pluginManagementService.js";
export { createSubagentsService } from "#src/domains/extensions/subagents/subagentsService.js";
export { createCommandsService } from "#src/domains/extensions/commands/commandsService.js";
export { createHooksService } from "#src/domains/extensions/hooks/hooksService.js";
export { createMemoryService } from "#src/domains/session/memory/memoryService.js";
export { createSettingsSyncService } from "#src/domains/settings/settings-sync/settingsSyncService.js";
export { createFeedbackDiagnosticArchive } from "#src/domains/desktop-integration/feedback/feedbackLogArchive.js";
export { createFeedbackService } from "#src/domains/desktop-integration/feedback/feedbackService.js";
export type { CreateFeedbackServiceOptions } from "#src/domains/desktop-integration/feedback/feedbackService.js";
export { createLocalPromptAttachmentTransferService } from "#src/domains/session/attachments/promptAttachmentTransferService.js";
export {
  createLocalConversationShareArtifactSource,
  createRemoteConversationShareArtifactSource,
} from "#src/domains/session/share/conversationShareArtifactSource.js";
export {
  createNodeApiClient,
  NodeApiClient,
} from "#src/domains/providers/builtin-providers/api/nodeApiClient.js";
export {
  createHostApiNetworkTransport,
  type HostApiNetworkTransport,
} from "#src/domains/providers/builtin-providers/api/nodeApiNetwork.js";
export {
  buildRuntimeProcessEnvPatch,
  captureLoginShellEnvSnapshot,
  normalizeRuntimeProcessEnv,
  prepareRuntimeProcessEnvPatch,
} from "#src/domains/runtime-environment/runtime-tools/runtimeCommandEnv.js";

// 定时任务管理与 scheduler 共用同一套 node-only 存储和 cron 语义。
export {
  AutomationRepo,
  DISPATCH_RETRY_BASE_MS,
  DISPATCH_RETRY_CAP_MS,
  DISPATCH_MAX_ATTEMPTS,
  CLAIM_STALE_MS,
  computeRetryAt,
} from "#src/domains/session/task-index/automationRepo.js";
export {
  AutomationService,
  InvalidCronExprError,
} from "#src/domains/session/task-index/automationService.js";
// host 域终态回填 files_changed 复用现有 task diff 汇总。
export { buildTaskChangeSummary } from "#src/domains/session/task-index/taskChangeSummary.js";
export { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
export {
  buildOfficialMcpAuthHeaders,
  createOfficialMcpAuthHeadersResolver,
  resolveOfficialMcpCredentials,
} from "#src/domains/extensions/mcp/officialMcpCredentials.js";
export {
  computeAutomationNextRunAt,
  computeNextRunAt,
  computeScheduleRuleNextRunAt,
  isOneShotAutomation,
  isValidCronExpr,
} from "#src/domains/session/task-index/automationCron.js";

import { ServiceCollection } from "#src/di/collection.js";
import { IFileService } from "#src/foundation/file/file.js";
import { IMediaPreviewService } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";
import { IGitService } from "#src/domains/workspace-git/git/git.js";
import { IGitCheckpointService } from "#src/domains/workspace-git/git/gitCheckpoint.js";
import { ISystemService } from "#src/foundation/system/system.js";
import { ITerminalService } from "#src/domains/terminal/terminal.js";
import { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import { IOnboardingRecordService } from "#src/domains/settings/onboarding/onboardingRecord.js";
import { ICredentialService } from "#src/domains/providers/credential/credential.js";
import { IBroadcastService } from "#src/foundation/broadcast/broadcast.js";
import { ILCodeTaskService } from "#src/domains/session/task-index/lcodeTaskService.js";
import type { TeamChatCleanupResolver } from "#src/domains/session/team-chat/node.js";
import { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { CuaOperationStateReporter } from "#src/domains/session/agent-host/cuaOperationTurnTracker.js";
import { ILCodeSessionService } from "#src/domains/session/session-rpc/lcodeSession.js";
import {
  createUnsupportedConversationShareService,
  IConversationShareService,
  type IConversationShareService as IConversationShareServiceType,
} from "#src/domains/session/share/conversationShare.js";
import {
  ConversationShareService,
  conversationShareConnectionScopeFactory,
} from "#src/domains/session/share/conversationShareService.js";
import { createLocalConversationShareArtifactSource } from "#src/domains/session/share/conversationShareArtifactSource.js";
import { ConversationShareHttpClient } from "#src/domains/session/share/conversationShareHttpClient.js";
import { IFileWatcherService } from "#src/foundation/file-watcher/fileWatcher.js";
import { IOAuthService } from "#src/domains/providers/oauth/oauth.js";
import { IUsageStatsService } from "#src/domains/session/usage-stats/usageStats.js";
import { IApplicationConfigService } from "#src/domains/settings/application-config/applicationConfig.js";
import { IClientScenesService } from "#src/domains/settings/client-scenes/clientScenes.js";
import { ISkillsService } from "#src/domains/extensions/skills/skills.js";
import { ISkillSyncService } from "#src/domains/extensions/skill-sync/skillSync.js";
import { IMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSync.js";
import { IPluginSyncService } from "#src/domains/extensions/plugin-sync/pluginSync.js";
import { IPluginsService } from "#src/domains/extensions/plugins/plugins.js";
import { IPluginManagementService } from "#src/domains/extensions/plugins/pluginManagement.js";
import { ISubagentsService } from "#src/domains/extensions/subagents/subagents.js";
import { ICommandsService } from "#src/domains/extensions/commands/commands.js";
import { IHooksService } from "#src/domains/extensions/hooks/hooks.js";
import { IMemoryService } from "#src/domains/session/memory/memory.js";
import { ISettingsSyncService } from "#src/domains/settings/settings-sync/settingsSync.js";
import { IFeedbackService } from "#src/domains/desktop-integration/feedback/feedback.js";
import { IPromptAttachmentTransferService } from "#src/domains/session/attachments/promptAttachmentTransfer.js";
import { createFileService } from "#src/foundation/file/fileService.js";
import { createMediaPreviewService } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";
import type { WorkspaceFileSearchFilter } from "#src/foundation/file/workspaceFileMentionFilter.js";
import { createGitService } from "#src/domains/workspace-git/git/gitService.js";
import { GitCommitMessageGenerator } from "#src/domains/workspace-git/git/gitCommitMessageGenerator.js";
import { createGitCheckpointService } from "#src/domains/workspace-git/git/gitCheckpointService.js";
import { IGitBackupService } from "#src/domains/workspace-git/git-backup/gitBackup.js";
import { createGitBackupService } from "#src/domains/workspace-git/git-backup/gitBackupService.js";
import { createProviderBackupSource } from "#src/domains/providers/model-provider/providerBackupSource.js";
import { createSystemService } from "#src/foundation/system/systemService.js";
import {
  createTerminalService,
  createPublicTerminalService,
} from "#src/domains/terminal/terminalService.js";
import { createSettingServiceWithMigrations } from "#src/domains/settings/app-settings/settingService.js";
import { createOnboardingRecordService } from "#src/domains/settings/onboarding/onboardingRecordService.js";
import { createObservableSettingService } from "#src/domains/settings/app-settings/observableSettingService.js";
import { createCredentialService } from "#src/domains/providers/credential/credentialService.js";
import { createBroadcastService } from "#src/foundation/broadcast/broadcastService.js";
import { rm } from "node:fs/promises";
import {
  createLCodeAgentService,
  worktreeExecutionOwner,
  runtimeProcessOwnerRegistry,
} from "#src/domains/session/agent-host/lcodeAgentService.js";
import type { LCodeAgentCommandResolver } from "#src/domains/session/agent-host/lcodeAgentProcessManager.js";
import { buildAgentTelemetrySpawnEnv } from "#src/domains/session/agent-host/agentTelemetryEnv.js";
import { resolveLCodeAgentPresentationSurface } from "#src/domains/session/agent-host/lcodeAgentPresentationSurface.js";
import { createLCodeTaskServiceAdapter } from "#src/domains/session/agent-host/lcodeTaskServiceAdapter.js";
import {
  finalizeRemovedProjectTasks,
  setProjectMemberTaskArchived,
} from "#src/domains/session/agent-host/projectTaskCleanup.js";
import { createLCodeSessionService } from "#src/domains/session/session-rpc/lcodeSessionService.js";
import { createLCodeTaskIndexSyncer } from "#src/domains/session/agent-host/lcodeTaskIndexSyncer.js";
import { TaskIndexRepo } from "#src/domains/session/task-index/taskIndexRepo.js";
import type { SessionMessageSendRequested } from "#src/domains/session/task-index/sessionMailbox.js";
import {
  createFileWatcherService,
  createPublicFileWatcherService,
} from "#src/foundation/file-watcher/fileWatcherService.js";
import { createOAuthService } from "#src/domains/providers/oauth/oauthService.js";
import { isCurrentOAuthCredentialRequest } from "#src/domains/providers/oauth/oauthUnauthorizedRequest.js";
import { OAuthCredentialRepo } from "#src/domains/providers/oauth/repo/oauthCredentialRepo.js";
import { readLegacyLCodeConfigProviders } from "#src/domains/providers/model-provider/legacyLCodeConfigProviderReader.js";
import { createProviderConfigRuntime } from "#src/domains/providers/model-provider/providerConfigRuntime.js";
import { fetchLCodeBuiltinRemoteRelease } from "#src/domains/providers/model-provider/lcodeBuiltinRemoteConfig.js";
import {
  createProviderRuntimeFromConfigRuntime,
  type ProviderRuntime,
} from "#src/domains/providers/model-provider/providerRuntime.js";
import {
  IModelSelectionService,
  IProviderSettingsService,
} from "#src/domains/providers/model-provider/providerFacadeServices.js";
import { createProviderSettingsConnectivityTester } from "#src/domains/providers/model-provider/providerSettingsConnectivity.js";
import {
  createProviderProvisioningSource,
  listProviderProvisioningCredentialKeys,
  PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS,
  resolveCredentialFilePath,
  type ProviderProvisioningSource,
} from "#src/domains/providers/model-provider/providerProvisioningSource.js";
import { createProviderProvisioningTarget } from "#src/domains/providers/model-provider/providerProvisioningTarget.js";
import { IProviderProvisioningTargetService } from "#src/domains/providers/model-provider/providerProvisioning.js";
import { resolveClientConfigPlatform } from "#src/domains/runtime-environment/runtime-tools/clientPlatform.js";
import {
  createAccountRequestAuthService,
  type IAccountRequestAuthService,
} from "#src/domains/providers/model-provider/accountRequestAuthService.js";
import { createUsageStatsService } from "#src/domains/session/usage-stats/usageStatsService.js";
import { createApplicationConfigService } from "#src/domains/settings/application-config/applicationConfigService.js";
import { createClientConfigService } from "#src/domains/settings/client-config/clientConfigService.js";
import { IClientConfigService } from "#src/domains/settings/client-config/clientConfig.js";
import { createClientScenesService } from "#src/domains/settings/client-scenes/clientScenesService.js";
import { createSkillsService } from "#src/domains/extensions/skills/skillsService.js";
import { createSkillSyncService } from "#src/domains/extensions/skill-sync/skillSyncService.js";
import { createMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSyncService.js";
import { createPluginSyncService } from "#src/domains/extensions/plugin-sync/pluginSyncService.js";
import { createPluginsService } from "#src/domains/extensions/plugins/pluginsService.js";
import { createPluginManagementService } from "#src/domains/extensions/plugins/pluginManagementService.js";
import { createSubagentsService } from "#src/domains/extensions/subagents/subagentsService.js";
import { createCommandsService } from "#src/domains/extensions/commands/commandsService.js";
import { createHooksService } from "#src/domains/extensions/hooks/hooksService.js";
import { createMemoryService } from "#src/domains/session/memory/memoryService.js";
import { buildLocalSessionRuntimePreferences } from "#src/domains/session/agent-host/sessionRuntimePreferences.js";
import { createSettingsSyncService } from "#src/domains/settings/settings-sync/settingsSyncService.js";
import {
  createFeedbackService,
  type CreateFeedbackServiceOptions,
} from "#src/domains/desktop-integration/feedback/feedbackService.js";
import { createLocalPromptAttachmentTransferService } from "#src/domains/session/attachments/promptAttachmentTransferService.js";
import { createNodeApiClient } from "#src/domains/providers/builtin-providers/api/nodeApiClient.js";
import {
  createHostApiNetworkTransport,
  type HostApiNetworkTransport,
} from "#src/domains/providers/builtin-providers/api/nodeApiNetwork.js";
import type {
  RuntimeProcessLifecycleReporter,
  RuntimeTaskReporter,
} from "#src/foundation/process/runtimeProcessLifecycle.js";
import { initializeRuntimeProcessEnv } from "#src/domains/runtime-environment/runtime-tools/runtimeCommandEnv.js";
import {
  buildAgentEndpointOriginEnv,
  buildAgentRuntimeEnv,
} from "#src/domains/runtime-environment/runtime-tools/agentProxyEnv.js";
import { ensureAppCaCert } from "#src/domains/runtime-environment/runtime-tools/appCaCert.js";
import { createServiceLogger, type ServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { createOfficialMcpAuthHeadersResolver } from "#src/domains/extensions/mcp/officialMcpCredentials.js";
import {
  BROKER_GENERATION_ENV,
  BROKER_SOCKET_ENV,
  BROKER_UNAVAILABLE_ENV,
  clearCuaProductHelperAgentEnvUnavailable,
  createCuaPipSessionService,
  createCuaProductMcpServerResolver,
  createProductCuaHelperHost,
  CuaHelperLifecycleManager,
  CuaProductHelperWorkspaceRegistry,
  hasCuaProductHelperAgentEnvUnavailable,
  ICuaPermissionService,
  ICuaPipSessionService,
  isCuaHelperError,
  isOfficialCuaPluginEnabledForWorkspace,
  isPotentialLCodeCuaAgentMcpServer,
  markCuaProductHelperAgentEnvUnavailable,
  queryHelperScreenRecordingPreflightViaLaunchServices,
  reapOrphanedHelpers,
  waitForCuaHelperStartup,
  type CuaHelperHost,
  type CuaHelperTransportHandle,
  type CuaHelperTransportRestartOptions,
  type CuaHelperTransportRestartResult,
  type ManagedCuaProductHelperHost,
  type CuaProductMcpServerResolver,
  type CuaProductMcpServerResolverContext,
  type CuaPermissionRestartOptions,
  type CuaPermissionRestartResult,
  type CuaPermissionStatusQueryOptions,
  type CuaPermissionStatusResult,
} from "#src/domains/desktop-integration/cua-permission-broker/index.js";
import {
  resolveCuaNodeRuntime,
  WindowsCuaDevRuntimeResolutionError,
  type CuaNodeRuntime,
  type WindowsCuaRuntime,
} from "#src/domains/desktop-integration/cua-permission-broker/windowsCuaDevRuntime.js";
import { createCanonicalCuaHelperInstaller } from "#src/domains/desktop-integration/cua-permission-broker/cuaHelperInstaller.js";
import { WindowsCuaHelperHost } from "#src/domains/desktop-integration/cua-permission-broker/windowsCuaDevHelperHost.js";
import { HELPER_APP_NAME } from "@lcode/lcode-cua/broker/helperConstants";
import { readMacCuaPermissionStatus } from "#src/domains/desktop-integration/cua-permission-broker/macCuaPermissionStatus.js";
import {
  diagnoseDesktopWindow,
  hasMacDiagnosticPermissions,
  helperStartFailure,
} from "#src/domains/desktop-integration/cua-permission-broker/cuaWindowDiagnostics.js";
import {
  LCODE_JWT_INVALID_BROADCAST_CHANNEL,
  formatLogPrefix,
  type ServiceAuthorityMode,
  resolveRuntimeLCodeEndpointOrigin,
  type BrowserBackendDescriptor,
  type BrowserClientMode,
  type BrowserCommand,
  isLCodeCuaMcpCommand,
  isRemoteWorkspaceIdentity,
  isLCodeCuaMcpPackageArg,
  isLCodeCuaInternalFeatureEnabled,
  LCODE_CUA_PRODUCT_HELPER_ENV_KEY,
  LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  type LCodeAutomation,
  type LCodeAutomationRun,
  getCapturedLCodeAgentTelemetryEnv,
  LCODE_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV,
  LCODE_VERSION,
  buildRuntimeLCodeApiUrl,
  createOfficialMcpTrustedOriginRegistry,
  findLocalProjectForWorkspace,
  buildProjectContextSnapshot,
  OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV,
  buildLocalMediaPreviewUrl,
  isProviderProvisioningAccountCredentialKey,
  describeProviderProvisioningFailure,
  type ProviderProvisioningTrigger,
  type TeamRoom,
} from "@lcode/shared";

// 这些 conversation-share 实现依赖 Node 文件系统；仅通过 @lcode/services/node 暴露，
// 防止 browser-safe 根入口把 node:* 依赖带进 renderer。
export {
  ConversationShareService,
  ConversationShareHttpClient,
  conversationShareConnectionScopeFactory,
};

const CUA_PRODUCT_HELPER_AGENT_ENV_RETRY_MS = 30_000;
// Cold-start budget: the Helper's first cold launch (large Node SEA + first-time Gatekeeper/notarization
// assessment) routinely exceeds the old 5s health budget; warm it is <1s. Give the cold path
// plenty of headroom. Runs off the agent-spawn critical path (see buildCuaProductHelperAgentEnv).
const CUA_HELPER_HEALTH_TIMEOUT_MS = 30_000;
// 有界 spawn grace：给正常的签名 Helper 冷启动一个短暂但现实的就绪窗口。实机上
// Gatekeeper + SEA 启动通常需要 300–500ms，旧 250ms 会把健康首启误判为 BROKER_UNAVAILABLE。
// 1s 后仍未就绪才 fail-closed，后台 startup 继续收敛；不会等待完整的 30s health budget。
// helper 随后 ready 时由 reconcileRecoveredHelper 只清理后续 spawn admission marker，绝不触碰
// 已有 Agent。绝不照搬 feat 的 10s caller wait。
const CUA_PRODUCT_HELPER_SPAWN_READY_DEADLINE_MS = 1_000;

type DefaultCuaProductHelper = {
  host: ManagedCuaProductHelperHost;
  macPermissionHost?: CuaHelperHost;
  resolver: CuaProductMcpServerResolver;
};

type ManagedDefaultCuaProductHelper = {
  helper: DefaultCuaProductHelper;
  seedContext?: CuaProductMcpServerResolverContext;
};

const cuaProductHelperAgentEnvRetryAt = new WeakMap<Pick<CuaHelperHost, "start">, number>();
const cuaProductHelperTrackedStart = new WeakMap<Pick<CuaHelperHost, "start">, Promise<unknown>>();
/**
 * 本次 startup 期间有 agent 消费过 reservation（拿了 Helper 尚未就绪时预留的 tuple）。
 *
 * 撤销路径不可省：那些 spawn 是**成功返回**的，从未进过 catch，所以 startup 最终失败时
 * 没有任何既有机制会把它们标记为需要重新 spawn。这里补上 mark，让后续 spawn 在 Helper
 * 不可用时继续 fail-closed；Helper ready 后只清理 marker，不回收已有 Agent。
 */
const cuaProductHelperReservedSpawns = new WeakSet<Pick<CuaHelperHost, "start">>();
/** Agent 已消费 Windows transport_ready tuple；full startup 后续失败时仍保留既有 Agent。 */
const cuaProductHelperTransportSpawns = new WeakSet<Pick<CuaHelperHost, "start">>();

function trackCuaProductHelperStartup(
  host: Pick<CuaHelperHost, "start">,
  startup: Promise<unknown>,
): void {
  if (cuaProductHelperTrackedStart.get(host) === startup) return;
  cuaProductHelperTrackedStart.set(host, startup);
  void startup.then(
    () => {
      cuaProductHelperAgentEnvRetryAt.delete(host);
      cuaProductHelperReservedSpawns.delete(host);
      cuaProductHelperTransportSpawns.delete(host);
      if (cuaProductHelperTrackedStart.get(host) === startup) {
        cuaProductHelperTrackedStart.delete(host);
      }
    },
    () => {
      // The caller may already have timed out while the shared 30s startup continued. Its eventual
      // failure must still establish backoff; otherwise every new task immediately repeats install/
      // launch/health work during a persistent failure.
      cuaProductHelperAgentEnvRetryAt.set(host, Date.now() + CUA_PRODUCT_HELPER_AGENT_ENV_RETRY_MS);
      if (cuaProductHelperReservedSpawns.delete(host)) {
        // 有 Agent 拿着预留 tuple 而 Helper 最终没起来 → 仅标记后续 spawn fail-closed，
        // 不反向销毁已有 Agent。
        markCuaProductHelperAgentEnvUnavailable(host);
      }
      if (cuaProductHelperTransportSpawns.delete(host)) {
        markCuaProductHelperAgentEnvUnavailable(host);
      }
      if (cuaProductHelperTrackedStart.get(host) === startup) {
        cuaProductHelperTrackedStart.delete(host);
      }
    },
  );
}

interface ManagedCuaHelperHostDispose {
  stop(): Promise<void>;
}

// 默认 Computer Use Helper 是长生命周期的独立 TCC 授权进程（持 broker socket + Accessibility/Screen Recording）。
// 它不是 IPC 服务，不进 ServiceCollection 的 disposeAll 列表，但 host 释放时必须显式终止它，否则会以
// 已授权主体常驻、甚至在 services 重建时再起一个 → 多实例/孤儿/权限主体泄漏。用与 ServiceCollection 绑定
// 的 WeakMap 侧表登记，dispose 时统一终止（best-effort，不阻断其它资源回收）。
const managedCuaHelperHosts = new WeakMap<ServiceCollection, ManagedCuaHelperHostDispose>();
const managedBuiltinPluginPidResolvers = new WeakMap<
  ServiceCollection,
  () => ReadonlyMap<number, string>
>();
const providerRuntimes = new WeakMap<ServiceCollection, ProviderRuntime>();
const providerProvisioningSources = new WeakMap<ServiceCollection, ProviderProvisioningSource>();
const providerProvisioningTriggerDisposers = new WeakMap<
  ServiceCollection,
  readonly (() => void)[]
>();
// dispose 链必须统一关闭：Windows 上句柄悬着会让宿主回收后临时目录 rm 撞 EBUSY
// （stdioDesktopPresentationSurface 单测稳定复现），Linux 的 unlink-while-open 语义掩盖了泄漏。
// 与其它侧表一样按 ServiceCollection 登记并在 dispose 时统一 close。
const sharedSqliteRepos = new WeakMap<ServiceCollection, ReadonlyArray<{ close(): void }>>();
const accountRequestAuthServices = new WeakMap<ServiceCollection, IAccountRequestAuthService>();
const providerAccountRelayOwners = new WeakMap<ServiceCollection, ProviderAccounts>();
const remoteProviderAccountRelays = new WeakMap<ServiceCollection, RemoteProviderAccounts>();

/** 只交给受信 stdio 连接，每条连接独立释放；不注册到 Renderer 或 HTTP RPC。 */
export function getProviderAccountRelaySource(
  services: ServiceCollection,
  allowApiKeyRelay = false,
) {
  const owner = providerAccountRelayOwners.get(services);
  if (!owner) return undefined;
  const runtime = allowApiKeyRelay ? providerRuntimes.get(services) : undefined;
  const apiRelay =
    runtime &&
    createDesktopApiKeyRelay({
      readProvider: async (id) => {
        await runtime.start();
        return runtime.registryService.getProvider(id);
      },
      readDefaultNetwork: async () => {
        const settings = await services.get(ISettingService).get();
        return {
          httpProxy: settings.httpProxy,
          noProxy: settings.httpProxyNoProxy,
          caCertPath: settings.httpProxyCaCertPath,
        };
      },
      readGatewayOrigin: async () =>
        resolveRuntimeLCodeEndpointOrigin(process.env, {
          overrideOrigin: (await services.get(ISettingService).get()).lcodeEndpointOrigin,
        }),
      send: (network, url, init) => runtime.fetchRelayedModel(network, url, init),
    });
  return createProviderAccountRelaySource(owner, apiRelay);
}

export function attachProviderAccountRelay(
  services: ServiceCollection,
  relay: ProviderAccountRelayService,
): () => void {
  return remoteProviderAccountRelays.get(services)?.attach(relay) ?? (() => {});
}

/** Local Host 进程内能力；不会随 ServiceCollection 暴露到通用 RPC Channel。 */
export function getAccountRequestAuthService(
  services: ServiceCollection,
): IAccountRequestAuthService | undefined {
  return accountRequestAuthServices.get(services);
}

/** Local Host 进程内的 Provisioning Source；不会把凭据通过通用 RPC 暴露给 Renderer。 */
export function getProviderProvisioningSource(
  services: ServiceCollection,
): ProviderProvisioningSource | undefined {
  return providerProvisioningSources.get(services);
}

const managedHostApiNetworkTransports = new WeakMap<ServiceCollection, HostApiNetworkTransport>();
// dispose 不属于 RPC 契约；Host 退出只释放调度，不改写用户的 enabled 配置。
const managedGitBackupDisposers = new WeakMap<ServiceCollection, () => void>();
const managedGitAuthorizationDisposers = new WeakMap<ServiceCollection, () => void>();
const managedRuntimeEnvironmentDisposers = new WeakMap<ServiceCollection, () => Promise<void>>();
const managedTerminalOwners = new WeakMap<
  ServiceCollection,
  ReturnType<typeof createTerminalService>
>();

export function registerManagedCuaHelperHostForDispose(
  services: ServiceCollection,
  host: ManagedCuaHelperHostDispose,
): void {
  managedCuaHelperHosts.set(services, host);
}

/** Local Host 资源监控采样读取内置插件直管进程（如 Windows CUA Helper）的实时 PID 归属。 */
export function getManagedBuiltinPluginPids(
  services: ServiceCollection,
): ReadonlyMap<number, string> | undefined {
  return managedBuiltinPluginPidResolvers.get(services)?.();
}

export function registerHostApiNetworkTransportForDispose(
  services: ServiceCollection,
  transport: HostApiNetworkTransport,
): void {
  managedHostApiNetworkTransports.set(services, transport);
}

export function shouldEnableDefaultCuaProductHelper(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): boolean {
  // 这里只判断打包资源/平台是否可用；workspace 启用 admission 由
  // isCuaEnabledForContext + shouldCreateDefaultCuaProductHelper 单点持有。复用 internal gate
  // 会让配置中已开启的正式插件因环境变量缺省而永远拿不到 Helper。
  const env = options.env ?? process.env;
  const explicit = env[LCODE_CUA_PRODUCT_HELPER_ENV_KEY]?.trim().toLowerCase();
  if (explicit === "0" || explicit === "false" || explicit === "off") return false;
  const platform = options.platform ?? process.platform;
  return platform === "darwin" || platform === "linux" || platform === "win32";
}

/**
 * 是否在当前 host 创建默认 CUA product Helper。Computer Use Helper 只能由**桌面本地** authority 创建：
 * - desktop-attached-remote 与 standalone-server 都绝不自动创建，避免远端 workspace 在错误的
 *   host 上启动 Helper，破坏 shared-host attachment 与权限边界；
 * - 已显式注入 resolver 时不重复创建。
 * 平台/环境层面的启用与否另由 shouldEnableDefaultCuaProductHelper 决定。
 */
export function shouldCreateDefaultCuaProductHelper(opts: {
  serviceAuthorityMode?: ServiceAuthorityMode;
  hasRemoteWorkspaceIdentity?: boolean;
  hasInjectedResolver: boolean;
  hasBuiltInCuaPlugin: boolean;
}): boolean {
  return (
    opts.hasBuiltInCuaPlugin &&
    opts.serviceAuthorityMode === "desktop-local" &&
    !opts.hasRemoteWorkspaceIdentity &&
    !opts.hasInjectedResolver
  );
}

export function shouldUseCuaPermissionService(opts: {
  platform?: NodeJS.Platform;
  cuaEnabled: boolean;
}): boolean {
  return (opts.platform ?? process.platform) === "darwin" && opts.cuaEnabled;
}

export function shouldRetainDefaultCuaProductHelper(): boolean {
  // CUA 开关只门控后续 Agent admission；已创建的 Helper 只在 Host/App dispose 时停止。
  return true;
}

export function shouldEnableCuaOperationStateReporter(opts: {
  serviceAuthorityMode?: ServiceAuthorityMode;
  hasReporter: boolean;
}): boolean {
  // CUA 操作状态属于物理桌面投影；远端 workspace/server 不得把自己的 turn 投影到本机屏幕。
  return opts.hasReporter && opts.serviceAuthorityMode === "desktop-local";
}

export {
  resolveCuaScreenRecordingState,
  runCuaScreenCaptureReadinessProbe,
} from "#src/domains/desktop-integration/cua-permission-broker/macCuaPermissionStatus.js";

export function createDynamicCuaProductMcpServerResolver(options: {
  isPluginEnabled: (context?: CuaProductMcpServerResolverContext) => boolean;
  getResolver: (
    context?: CuaProductMcpServerResolverContext,
  ) => CuaProductMcpServerResolver | undefined | Promise<CuaProductMcpServerResolver | undefined>;
  isResolverCurrent?: (
    resolver: CuaProductMcpServerResolver,
    context?: CuaProductMcpServerResolverContext,
  ) => boolean;
}): CuaProductMcpServerResolver {
  return {
    async resolveMcpServers(servers, context) {
      if (!options.isPluginEnabled(context)) return servers;
      const resolver = await options.getResolver(context);
      if (!resolver) return servers;
      const resolved = await resolver.resolveMcpServers(servers, context);
      // delegate 可能跨过 Helper start/health await；dispose 在等待中置 terminal 时，不能把旧代际
      // 刚注入的 socket/token 交给晚到 Agent。移除 CUA candidate，保持其它 MCP 原样。
      return options.isResolverCurrent?.(resolver, context) === false
        ? servers?.filter((server) => !isPotentialLCodeCuaAgentMcpServer(server))
        : resolved;
    },
    async restart() {
      // 委托到底层真实 resolver（由 ICuaPermissionService.restartHelper 经此调用）。
      const resolver = await options.getResolver();
      if (!resolver) {
        throw new Error("LCode Computer Use is not enabled (plugin off or not product mode).");
      }
      await resolver.restart();
    },
    async restartAfterPermissionGrant(onboardingSessionId) {
      // 授权完成后的 restart 必须保留 session id，才能复用底层的幂等与时序保障。
      const resolver = await options.getResolver();
      if (!resolver) {
        throw new Error("LCode Computer Use is not enabled (plugin off or not product mode).");
      }
      await resolver.restartAfterPermissionGrant(onboardingSessionId);
    },
  };
}

let orphanHelperReaperHasRun = false;

type CreateDefaultCuaProductHelperOptions = {
  // 转发给 resolver，restart 前用来判断是否有活跃 turn（见 cuaProductMcpResolver.ts）。
  // desktop-local agent service 会提供真实的 CUA turn 状态；其他调用方没有该状态时才回退为 false。
  hasActiveTurn?: () => boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  arch?: NodeJS.Architecture;
  electronVersion?: string;
  resolveNodeRuntime?: () => Promise<CuaNodeRuntime>;
  resolveWindowsRuntime?: () => Promise<WindowsCuaRuntime>;
  createMacHost?: () => CuaHelperHost;
  createNodeHost?: (runtime: CuaNodeRuntime) => ManagedCuaProductHelperHost;
  createWindowsHost?: (runtime: WindowsCuaRuntime) => ManagedCuaProductHelperHost;
};

/**
 * Windows/Linux Helper 宿主的懒解析包装：把「解析安装包运行时」推迟到首次 start()/checkHealth()，
 * 并把解析结果缓存（含 rejection）。
 *
 * resolveWindowsCuaRuntime 可能因 missing-native-addon、artifact-integrity-mismatch、
 * incompatible-runtime-manifest 等原因失败。若只向调用方抛错而没有诊断记录，设置页的
 * 「未加载」状态无法说明具体原因。因此在这里记录一条带 reason 的
 * error 日志，且因为 rejection 被缓存、日志挂在同一条 promise 链上，重复 start() 不会刷屏。
 * 载荷只有 reason/artifact/errorName/message：解析发生在 mint token 与命名管道之前，天然不含密钥。
 */
export function createCuaNodeHelperHost(options: {
  resolveRuntime: () => Promise<WindowsCuaRuntime>;
  createHost: (runtime: WindowsCuaRuntime) => ManagedCuaProductHelperHost;
  logger?: ServiceLogger;
}): ManagedCuaProductHelperHost {
  let host: ManagedCuaProductHelperHost | undefined;
  let resolving: Promise<ManagedCuaProductHelperHost> | undefined;
  let stopped = false;
  let lifecycleEpoch = 0;
  let stopDrain: Promise<void> | undefined;
  const logResolutionFailure = (error: unknown): void => {
    if (!options.logger) return;
    const resolutionError =
      error instanceof WindowsCuaDevRuntimeResolutionError ? error : undefined;
    const artifact = resolutionError?.artifact;
    options.logger.error(undefined, "CUA Node Helper runtime resolution failed", {
      reason: resolutionError?.reason ?? "unknown",
      ...(artifact ? { artifact } : {}),
      errorName: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    });
  };
  const assertActive = (epoch: number): void => {
    if (stopped || epoch !== lifecycleEpoch) {
      throw new Error("Computer Use Helper startup stopped");
    }
  };
  const getHost = async (epoch: number): Promise<ManagedCuaProductHelperHost> => {
    assertActive(epoch);
    if (host) return host;
    resolving ??= options
      .resolveRuntime()
      // catch 只包住 resolveRuntime 本身：下面 then 里的 assertActive 抛出是 stop() 竞态，不是解析失败，
      // 不能混进同一条诊断日志。
      .catch((error: unknown) => {
        logResolutionFailure(error);
        throw error;
      })
      .then((runtime) => {
        // stop() 会同步推进 epoch。运行时解析完成后必须再次检查，防止 dispose 返回后才构造并启动孤儿 Helper。
        assertActive(epoch);
        const nextHost = options.createHost(runtime);
        assertActive(epoch);
        host = nextHost;
        return nextHost;
      });
    const resolvedHost = await resolving;
    assertActive(epoch);
    return resolvedHost;
  };
  const withActiveHost = async <T>(
    operation: (activeHost: ManagedCuaProductHelperHost) => Promise<T>,
  ): Promise<T> => {
    const epoch = lifecycleEpoch;
    const activeHost = await getHost(epoch);
    assertActive(epoch);
    return operation(activeHost);
  };
  return {
    get running() {
      return host?.running ?? false;
    },
    get pid() {
      return host?.pid ?? null;
    },
    get socketPath() {
      return host?.socketPath ?? null;
    },
    get pipSocketPath() {
      return host?.pipSocketPath ?? null;
    },
    get pluginAuthority() {
      return host?.pluginAuthority ?? null;
    },
    get generation() {
      return host?.generation;
    },
    async start() {
      return withActiveHost((activeHost) => activeHost.start());
    },
    async checkHealth(timeoutMs?: number) {
      return withActiveHost((activeHost) => activeHost.checkHealth(timeoutMs));
    },
    async waitForTransport(timeoutMs?: number) {
      return withActiveHost((activeHost) => {
        if (!activeHost.waitForTransport) {
          // 兼容旧注入 Host：没有两阶段接口时，完整 start handle 就是唯一可用 tuple。
          return activeHost.start().then((handle) => ({
            socketPath: handle.socketPath,
            pipSocketPath: handle.pipSocketPath,
            pluginAuthority: handle.pluginAuthority,
            generation: handle.generation,
          }));
        }
        return activeHost.waitForTransport(timeoutMs);
      });
    },
    async restart() {
      return withActiveHost((activeHost) => activeHost.restart());
    },
    async restartAfterCurrentStart() {
      return withActiveHost((activeHost) => activeHost.restartAfterCurrentStart());
    },
    async restartAfterCurrentStartPreservingTransport(
      restartOptions?: CuaHelperTransportRestartOptions,
    ): Promise<CuaHelperTransportRestartResult> {
      return withActiveHost((activeHost) => {
        if (activeHost.restartAfterCurrentStartPreservingTransport) {
          return activeHost.restartAfterCurrentStartPreservingTransport(restartOptions);
        }
        // 兼容旧注入 Host：wrapper 一旦暴露 preserving 接口，就必须代为提交 fresh-start
        // marker；否则开放 Helper 会在新 tuple 已启动后判定 fail-closed 契约被破坏。
        restartOptions?.beforeFreshStart?.();
        return activeHost.restartAfterCurrentStart().then((handle) => ({ handle, reused: false }));
      });
    },
    async stop() {
      if (stopDrain) return stopDrain;
      stopped = true;
      lifecycleEpoch += 1;
      const pendingResolution = resolving;
      stopDrain = (async () => {
        // 等待已开始的解析落定，确保它观察到 terminal epoch；否则 dispose 之后仍可能晚到地启动 Helper。
        await pendingResolution?.catch(() => undefined);
        await host?.stop();
      })();
      return stopDrain;
    },
  };
}

/** Compatibility wrapper for existing Windows-only callers. */
export function createWindowsCuaHelperHost(
  options: Parameters<typeof createCuaNodeHelperHost>[0],
): ManagedCuaProductHelperHost {
  return createCuaNodeHelperHost(options);
}

export function createDefaultCuaProductHelper(
  options: CreateDefaultCuaProductHelperOptions,
): DefaultCuaProductHelper | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!shouldEnableDefaultCuaProductHelper({ platform, env })) {
    return undefined;
  }
  const logger = createServiceLogger("cua-product-helper");
  // Best-effort, once per process: reap Helpers orphaned by prior sessions before minting a
  // fresh one. Complements the per-Helper launcher-pid watchdog (helperMain); the reaper never
  // throws, so it cannot block startup.
  if (platform === "darwin" && !orphanHelperReaperHasRun) {
    orphanHelperReaperHasRun = true;
    reapOrphanedHelpers({ logger, env });
  }
  let macPermissionHost: CuaHelperHost | undefined;
  let host: ManagedCuaProductHelperHost;
  if (platform === "darwin") {
    // 修复：传入本次 Local Host 冻结的 env 与 resourcesPath，避免回落读取全局 process.env。
    const bundledHelperAppPath = resolveBundledCuaHelperAppPath(env, options.resourcesPath);
    if (!bundledHelperAppPath) {
      logger.error(
        undefined,
        "CUA product Helper is unavailable: packaged Resources path was not resolved",
      );
      return undefined;
    }
    macPermissionHost =
      options.createMacHost?.() ??
      createProductCuaHelperHost({
        logger,
        // 根因：使用全局 process.env 会让 host 与本次 Local Host 的冻结环境分叉，
        // 预检/安装器可能因此选择另一套开发或产品策略。
        env,
        helperInstaller: createCanonicalCuaHelperInstaller({
          logger,
          env,
          bundledAppPath: bundledHelperAppPath,
        }),
        // 冲突解决原则：macOS 继续严格消费应用内置 Helper，不能退回下载源；
        // Windows 才走下方独立的安装包 runtime 解析链路。
        bundledHelperAppPath,
        // tolerate the Helper's cold first-launch instead of the 5s default.
        healthTimeoutMs: CUA_HELPER_HEALTH_TIMEOUT_MS,
        queryScreenRecordingPreflight: queryHelperScreenRecordingPreflightViaLaunchServices,
        // 开放 Helper 的产品策略在本仓固定为启用 PiP、禁用后台控制；调用方不再传伪动态
        // getter，避免 services 与 Helper runtime 各保存一份策略。
      });
    host = macPermissionHost;
  } else {
    host = createCuaNodeHelperHost({
      resolveRuntime:
        options.resolveNodeRuntime ??
        (platform === "win32" ? options.resolveWindowsRuntime : undefined) ??
        (() =>
          resolveCuaNodeRuntime({
            platform,
            env,
            resourcesPath: options.resourcesPath,
            arch: options.arch,
            electronVersion: options.electronVersion,
          })),
      createHost:
        options.createNodeHost ??
        (platform === "win32" ? options.createWindowsHost : undefined) ??
        ((runtime) =>
          new WindowsCuaHelperHost({
            runtime,
            logger,
          })),
      logger,
    });
  }
  const resolver = createCuaProductMcpServerResolver(host, {
    hasActiveTurn: options.hasActiveTurn,
  });
  return {
    host,
    ...(macPermissionHost ? { macPermissionHost } : {}),
    resolver,
  };
}

export { LCODE_CUA_BUNDLED_HELPER_APP_PATH_ENV } from "#src/domains/desktop-integration/cua-permission-broker/helperEnvironment.js";
import { LCODE_CUA_BUNDLED_HELPER_APP_PATH_ENV } from "#src/domains/desktop-integration/cua-permission-broker/helperEnvironment.js";

export function resolveBundledCuaHelperAppPath(
  env: NodeJS.ProcessEnv = process.env,
  explicitResourcesPath?: string,
): string | undefined {
  const injectedPath = env[LCODE_CUA_BUNDLED_HELPER_APP_PATH_ENV]?.trim();
  if (injectedPath) {
    return injectedPath;
  }
  const resourcesPath =
    explicitResourcesPath?.trim() ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath?.trim();
  return resourcesPath ? join(resourcesPath, "cua-helper", HELPER_APP_NAME) : undefined;
}

export { isOfficialCuaPluginEnabledForWorkspace };

export function hasGlobalCliLCodeCuaServer(env: NodeJS.ProcessEnv = process.env): boolean {
  const home = env.HOME?.trim() || homedir();
  const configPath = join(home, ".lcode", "cli", "config.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  if (isRecord(parsed.features) && parsed.features.mcp === false) return false;
  if (!isRecord(parsed.mcp) || !isRecord(parsed.mcp.servers)) return false;
  return Object.entries(parsed.mcp.servers).some(([name, config]) =>
    isGlobalCliLCodeCuaServer(name, config),
  );
}

function isGlobalCliLCodeCuaServer(name: string, config: unknown): boolean {
  if (!isRecord(config)) return false;
  if (config.enabled === false) return false;
  if (typeof config.type === "string" && config.type !== "stdio") return false;
  if (name === "computer-use") return true;
  // 与 desktop/services resolver 和 CLI bootstrap 共用 @lcode/shared 的单一事实源，避免第三处
  // 判定漂移：git/.git/本地路径形态的 lcode-cua 若这里漏判，全局 CLI env 注入不会带 broker
  // socket/token，agent 会回退成 Python/uvx 自己持有 macOS TCC（违反 product broker 边界）。
  if (typeof config.command === "string" && isLCodeCuaMcpCommand(config.command)) {
    return true;
  }
  return (
    Array.isArray(config.args) &&
    config.args.some((arg) => typeof arg === "string" && isLCodeCuaMcpPackageArg(arg))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildCuaBrokerCredentialEnv(
  transport: Pick<CuaHelperTransportHandle, "socketPath" | "pluginAuthority" | "generation">,
): Record<string, string> {
  return {
    [BROKER_SOCKET_ENV]: transport.socketPath,
    [LCODE_CUA_PLUGIN_AUTHORITY_ENV_KEY]: transport.pluginAuthority,
    [BROKER_GENERATION_ENV]: String(transport.generation ?? 0),
  };
}

export async function buildCuaProductHelperAgentEnv(
  host:
    | (Pick<CuaHelperHost, "start"> &
        Partial<
          Pick<CuaHelperHost, "running" | "checkHealth" | "reservedTransport"> & {
            waitForTransport(timeoutMs?: number): Promise<CuaHelperTransportHandle>;
          }
        >)
    | undefined,
  logger = createServiceLogger("cua-product-helper"),
): Promise<Record<string, string>> {
  if (!host) return {};
  if (hasCuaProductHelperAgentEnvUnavailable(host)) {
    // marker 可能已过时：权限授予或后台冷启动完成后，Helper 已恢复，但内置插件尚未加载，
    // 没有新的 resolver 调用来清理 marker。历史上这会让第二次打开应用仍显示 0 tools。
    // 只做一次有界短探针：健康时清 marker 并下发当前 live tuple，否则立即 fail-closed。
    // 此处和 reconcileRecoveredHelper 都只收敛后续 spawn 的 admission，不回收已有 Agent。
    if (host.running && host.checkHealth) {
      try {
        await host.checkHealth(CUA_PRODUCT_HELPER_SPAWN_READY_DEADLINE_MS);
        clearCuaProductHelperAgentEnvUnavailable(host);
      } catch {
        // helper 仍在恢复（冷启动 / 轮换在途）——不阻塞，交给下一次 demand boundary。
      }
    }
    if (hasCuaProductHelperAgentEnvUnavailable(host)) {
      return {
        [BROKER_UNAVAILABLE_ENV]:
          "broker_unavailable: recovered Helper credentials are waiting for a future spawn",
      };
    }
  }
  const retryAt = cuaProductHelperAgentEnvRetryAt.get(host);
  // 非阻塞设计（用户硬约束）：spawn 绝不卡在冷启动上。warm helper（host.running）走快速
  // checkHealth（1s 上限，健康 helper 毫秒级返回；只有病态 helper 才吃满，可接受）；cold helper
  // 已有安全预留时立即返回，否则走有界 1s deadline race，超时且无预留才 fail-closed 到
  // BROKER_UNAVAILABLE，后台共享 startup 继续收敛。resolver 会在后续 request boundary
  // 只收敛后续 spawn admission，再开放 broker tuple；
  // 绝不从后台 completion 异步打断首个 session，也绝不让 spawn 等 10s。
  //
  // fail-closed 理由：CLI 全局配置里存在 lcode-cua 时，返回空 env 会让 agent 按原始
  // 无 broker 凭据启动 MCP 子进程会绕过已获授权的 Helper broker，让 Python
  // MCP 成为实际 TCC 执行主体。broker 未就绪时必须返回 BROKER_UNAVAILABLE，绝不返回空 env。
  try {
    if (host.running && host.checkHealth) {
      // start() intentionally returns an existing handle without probing. Never spawn a new agent
      // with a dead Helper's stale tuple; the session resolver owns on-demand Helper restart,
      // while this lower-level spawn path fails closed until that recovery completes.
      await host.checkHealth(1000);
      // A successful resolver rotation may have recovered the same host while an earlier spawn
      // failure left a retry marker. Healthy live credentials always supersede stale backoff.
      cuaProductHelperAgentEnvRetryAt.delete(host);
      if (hasCuaProductHelperAgentEnvUnavailable(host)) {
        return {
          [BROKER_UNAVAILABLE_ENV]:
            "broker_unavailable: recovered Helper credentials are waiting for a future spawn",
        };
      }
    } else if (retryAt && Date.now() < retryAt) {
      return {
        [BROKER_UNAVAILABLE_ENV]: "broker_unavailable: helper startup retry is deferred",
      };
    }
    const startup = host.start();
    trackCuaProductHelperStartup(host, startup);
    if (host.waitForTransport) {
      // Windows named pipes cannot reserve/rename a final socket. The Helper sends
      // transport_ready once the pipe is bound; use that tuple while full health
      // (native/UIA initialization) continues in the shared startup promise.
      const transport = await waitForCuaHelperStartup(
        host.waitForTransport(CUA_PRODUCT_HELPER_SPAWN_READY_DEADLINE_MS),
        CUA_PRODUCT_HELPER_SPAWN_READY_DEADLINE_MS,
      );
      if (hasCuaProductHelperAgentEnvUnavailable(host)) {
        return {
          [BROKER_UNAVAILABLE_ENV]:
            "broker_unavailable: recovered Helper credentials are waiting for a future spawn",
        };
      }
      cuaProductHelperTransportSpawns.add(host);
      cuaProductHelperAgentEnvRetryAt.delete(host);
      return buildCuaBrokerCredentialEnv(transport);
    }
    // 原来只在 1s 超时后读取预留 tuple，Host 已安全占住 socket 时也会白等。
    // 复用原准入条件提前返回；完整 startup 的失败仍由上面的 tracker 收敛。
    const reserved = host.reservedTransport;
    if (reserved && !hasCuaProductHelperAgentEnvUnavailable(host)) {
      cuaProductHelperReservedSpawns.add(host);
      cuaProductHelperAgentEnvRetryAt.delete(host);
      // 这条 reserved 分支不再下发 BROKER_TOKEN_ENV：broker
      // token 鉴权已整体删除（连接门是代码签名身份）。凭据只剩 socket + authority。
      return buildCuaBrokerCredentialEnv(reserved);
    }
    // 有界 deadline race：cold launch 没在 1s 内 ready 且无预留才 fail-closed。waitForCuaHelperStartup
    // 超时抛 caller_timeout（被下面 catch 当作"后台仍在跑"，不额外设 retryAt）。
    const handle = await waitForCuaHelperStartup(
      startup,
      CUA_PRODUCT_HELPER_SPAWN_READY_DEADLINE_MS,
    );
    // Another concurrent spawn may have timed out while this caller was waiting on the shared
    // startup. Never expose the recovered tuple while the resolver still has a pending admission marker.
    if (hasCuaProductHelperAgentEnvUnavailable(host)) {
      return {
        [BROKER_UNAVAILABLE_ENV]:
          "broker_unavailable: recovered Helper credentials are waiting for a future spawn",
      };
    }
    cuaProductHelperAgentEnvRetryAt.delete(host);
    return buildCuaBrokerCredentialEnv(handle);
  } catch (error) {
    // caller_timeout 仅表示共享的 30s startup 仍在后台运行；trackCuaProductHelperStartup 会在其
    // 真正失败时建立 backoff。这里提前退避会让已经 ready 的 Helper 仍被后续 Agent 错误禁用。
    const isCallerTimeout = isCuaHelperError(error) && error.code === "caller_timeout";
    if (isCallerTimeout) {
      // 冷启动 rendezvous：Helper 还在起，但 host 已经占住 final socket 并预留了 tuple。
      // 此时下发的凭据是**可用**的——final 上是 host 占位，未验签的 Helper 绑在 .pending
      // 上够不到它；client 连上占位会被立刻 destroy 并按 broker_unavailable 退避重试，
      // Helper 验证通过后 host 原子 rename 让渡，重试自然落到真 Helper 上。
      //
      // 这条分支存在的意义：Helper 未 ready 时只拒绝本次 Agent 的 CUA MCP admission；
      // Helper ready 后仍只影响后续 Agent spawn，不能通过 lifecycle 操作连带冲掉已有会话。
      const reserved = host.reservedTransport;
      if (reserved && !hasCuaProductHelperAgentEnvUnavailable(host)) {
        // 上面的 unavailable marker 检查优先：未完成 admission 收敛时不放出 tuple。
        cuaProductHelperReservedSpawns.add(host);
        cuaProductHelperAgentEnvRetryAt.delete(host);
        return buildCuaBrokerCredentialEnv(reserved);
      }
    }
    markCuaProductHelperAgentEnvUnavailable(host);
    if (!isCallerTimeout) {
      cuaProductHelperAgentEnvRetryAt.set(host, Date.now() + CUA_PRODUCT_HELPER_AGENT_ENV_RETRY_MS);
    }
    logger.warn(
      undefined,
      `Computer Use Helper broker_unavailable; disabling workspace lcode-cua MCP server for this agent spawn (${cuaHelperStartErrorDetail(error)})`,
    );
    return {
      [BROKER_UNAVAILABLE_ENV]: isCallerTimeout
        ? // 冷启动仍在后台跑——"warming up"，reconcileRecoveredHelper 会在 helper ready 后
          // 只清理后续 spawn marker。
          "broker_unavailable: helper broker warming up"
        : `broker_unavailable: ${cuaHelperStartErrorDetail(error)}`,
    };
  }
}

function cuaHelperStartErrorDetail(error: unknown): string {
  return isCuaHelperError(error)
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message
      : String(error);
}

/**
 * 创建包含所有本地服务的 ServiceCollection
 *
 * @param options.parentPort - Electron host process 的 parentPort，
 *        用于 BroadcastService 跨窗口中转。传 null 则广播为空操作。
 */
export function createLocalServices(options: {
  /** Desktop 使用 original-fs，避免 ASAR 虚拟目录阻塞受管目录删除。 */
  removeWorktreeDirectory?: (path: string) => Promise<void>;
  /** 环境只会提交已验证的 temp/cache/logs 根；Desktop 同样使用物理 fs。 */
  removeRuntimeResourceDirectory?: (path: string) => Promise<void>;
  parentPort?: Parameters<typeof createBroadcastService>[0];
  /** Host 装配层注入的设置权威；与网络 transport 必须来自同一 Window Host 生命周期。 */
  settingService?: ISettingService;
  /** 与注入的本地 Setting 共用写队列；外部远端 Setting 不传，由其权威 Host 完成迁移。 */
  prepareLegacyAccountConnections?: ReturnType<
    typeof createSettingServiceWithMigrations
  >["prepareLegacyAccountConnections"];
  /** 注入后由 ServiceCollection 接管释放，并供 Host 其它 app-managed 下载复用。 */
  hostApiNetworkTransport?: HostApiNetworkTransport;
  /** Desktop Host 请求 Main 登记 Agent 已授权的精确本地视频路径。 */
  authorizeLocalMediaPreviewPath?: (path: string) => Promise<string>;
  feedback?: Partial<
    Omit<CreateFeedbackServiceOptions, "apiClient" | "credentialService" | "oauthService">
  >;
  processLifecycleReporter?: RuntimeProcessLifecycleReporter;
  taskRuntimeReporter?: RuntimeTaskReporter;
  /** workspace 文件搜索默认使用内置过滤器；后续规则来源只需在 Host 装配时注入最终实现。 */
  workspaceFileSearchFilter?: WorkspaceFileSearchFilter;
  forwardSessionMessageSendRequested?: (
    request: SessionMessageSendRequested,
  ) => Promise<void> | void;
  /** desktop local host 在 manual run 落库后直���派发，不经过 scheduler 正常路径。 */
  onAutomationManualRunRequested?: (params: {
    automation: LCodeAutomation;
    run: LCodeAutomationRun;
  }) => Promise<void>;
  resolveTeamChatAgentService?: (room: TeamRoom) => ILCodeAgentService | null;
  resolveTeamChatCleanup?: TeamChatCleanupResolver;
  // 注入点：默认 resolver 已能覆盖 dev/桌面/SSH 远端三类形态；
  // 测试或特殊宿主想强制走自定义 binary/参数时从这里注入。
  lcodeAgentCommandResolver?: LCodeAgentCommandResolver;
  /** Desktop Main 提前异步采集的本机 runtime 环境；Local Host 注入后不再同步启动 login shell。 */
  runtimeProcessEnvPatch?: Record<string, string>;
  /** 本地桌面上次 workspace 缺失时，仅用于 Agent 子进程 spawn.cwd 兜底。 */
  lcodeAgentSpawnFallbackCwd?: string;
  /** desktop-attached remote server 从 Desktop Host 收到的一次性 Agent 网络配置。 */
  remoteAgentNetwork?: {
    httpProxy?: string;
    noProxy?: string;
  };
  /** 所属 Environment 的 LCode Built-in Provider Config 物理路径。 */
  lcodeBuiltinProviderConfigFilePath: string;
  /** HTTP Server 只有在调用方明确配置认证时才暴露跨 Environment Provisioning target。 */
  providerProvisioningTargetEnabled?: boolean;
  /** 仅受信 Desktop stdio 连接启用；OAuth grant/续期 owner 保持在本机。 */
  providerAccountRelayEnabled?: boolean;
  /** Desktop Host 私有通知；只在 Source 成功持久化后请求 Main 调度远端镜像。 */
  onProviderProvisioningSourceChanged?: (
    trigger: Exclude<ProviderProvisioningTrigger, "environment-online">,
  ) => void;
  serviceAuthorityMode?: ServiceAuthorityMode;
  cuaProductMcpServerResolver?: CuaProductMcpServerResolver;
  agentRuntimeContext?: {
    getDeviceMid?: () => string | undefined;
    runtimeSurface?: "desktop_local_host" | "remote_workspace_host";
  };
  /** browser-use 执行桥（host→main WebContentsView+CDP）；desktop host 注入，缺省则 browser 不可用。 */
  browserControlExecutor?: {
    list(input: {
      requestId: string;
      sessionId: string;
      turnId?: string;
      workspaceKey: string;
      workspacePath: string;
      workspaceIdentity?: string;
      remoteSessionId?: string;
      clientMode: BrowserClientMode;
      sessionContext: "live" | "cached";
    }): Promise<BrowserBackendDescriptor[]>;
    execute(input: {
      requestId: string;
      browserId?: string;
      browserGeneration?: number;
      sessionId: string;
      turnId?: string;
      workspaceKey: string;
      workspacePath: string;
      workspaceIdentity?: string;
      remoteSessionId?: string;
      clientMode: BrowserClientMode;
      sessionContext: "live" | "cached";
      command: BrowserCommand;
    }): Promise<{ ok: boolean; [k: string]: unknown }>;
  };
  /** Windows desktop-local Host 的 CUA turn 状态投影；其它 authority 会在装配层拒绝。 */
  cuaOperationStateReporter?: CuaOperationStateReporter;
}): ServiceCollection {
  const isDesktopAttachedRemote = options?.serviceAuthorityMode === "desktop-attached-remote";
  // host / remote server 以前直接沿用当前进程环境启动后续服务。
  // GUI 启动的 desktop、SSH/WSL/Docker 拉起的 remote server 往往拿不到用户 login shell 里的 PATH，
  // 导致 bun 这类只在 shell profile 里追加的命令在 LCode Agent/终端里不可见。
  // 这里在所有本地服务启动前统一修正运行时环境，并顺带把内置 rg 注入 PATH，
  // 让 LCode Agent、终端、认证 runtime 共用同一套命令解析结果。
  initializeRuntimeProcessEnv(options?.runtimeProcessEnvPatch);

  const desktopContextPromptEnabledRaw =
    process.env[LCODE_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV]?.trim();
  const desktopContextPromptEnabled =
    desktopContextPromptEnabledRaw === "1"
      ? true
      : desktopContextPromptEnabledRaw === "0"
        ? false
        : undefined;

  // app 自签 CA：首次启动生成一份根 CA（幂等），供 agent 子进程经 NODE_EXTRA_CA_CERTS 信任、
  // 出口代理用其私钥重签。生成失败不应阻断启动（例如只读文件系统），仅记录日志后继续。
  try {
    ensureAppCaCert();
  } catch (error) {
    console.error(formatLogPrefix("appCaCert", process.pid), "ensure app CA cert failed:", error);
  }

  const localSettings = options?.settingService ? null : createSettingServiceWithMigrations();
  const settingService = createObservableSettingService(
    options?.settingService ?? localSettings!.service,
  );
  const resolveCurrentLCodeEndpointOrigin = async () =>
    resolveRuntimeLCodeEndpointOrigin(process.env, {
      overrideOrigin: (await settingService.get()).lcodeEndpointOrigin,
    });
  const provisioningOAuthKeys = new Set<string>(PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS);
  const credentialService = createCredentialService({
    onDidMutate: ({ key }) => {
      if (provisioningOAuthKeys.has(key) || isProviderProvisioningAccountCredentialKey(key)) {
        options.onProviderProvisioningSourceChanged?.("credential");
      }
    },
  });
  const resolveDefaultNetwork = async () => {
    const settings = await settingService.get();
    return {
      httpProxy: settings.httpProxy,
      noProxy: settings.httpProxyNoProxy,
      caCertPath: settings.httpProxyCaCertPath,
    };
  };
  const gitManagementOwner = createGitManagementService({
    credentials: credentialService,
    oauthNetworkOptions: resolveDefaultNetwork,
  });
  const managedGitCommand = createManagedGitCommand(gitManagementOwner);
  const broadcastService = createBroadcastService(options?.parentPort ?? null);
  // 检查点也必须使用用户配置的 Git，不能在审核/工作树之外悄悄回到系统 binary。
  const gitCheckpointService = createGitCheckpointService({ commandProvider: managedGitCommand });
  const hostApiNetworkTransport =
    options?.hostApiNetworkTransport ?? createHostApiNetworkTransport(resolveDefaultNetwork);
  const lcodeJwtLogoutHandlerRef: {
    current: ((input: string | URL, headers: Headers) => void) | null;
  } = { current: null };
  const apiClient = createNodeApiClient({
    fetchImpl: hostApiNetworkTransport.fetch,
    onLcodeJwtInvalid: (input, headers) => lcodeJwtLogoutHandlerRef.current?.(input, headers),
    isLcodeJwtRequest: (input, headers) =>
      isCurrentOAuthCredentialRequest({ input, headers, credentialService }),
    resolveLCodeEndpointOrigin: resolveCurrentLCodeEndpointOrigin,
  });
  const systemService = createSystemService();
  // onboarding 完成记录：userId 由登录态补全（apikey/未登录为 null）。
  const onboardingRecordService = createOnboardingRecordService({
    loadUserId: async () => (await oauthCredentialRepo.loadActiveUserProfile())?.id ?? null,
  });
  const oauthCredentialRepo = new OAuthCredentialRepo(credentialService, {});
  const accountRequestAuthService = createAccountRequestAuthService();
  const providerConfigLog = createServiceLogger("provider-config");
  const clientConfigPlatform = resolveClientConfigPlatform();
  const providerConfigRuntime = createProviderConfigRuntime({
    lcodeBuiltinFilePath: options.lcodeBuiltinProviderConfigFilePath,
    lcodeBuiltinEnvironment: {
      environmentConfigRoot: resolveAppConfigDir(),
      platform: clientConfigPlatform,
      appVersion: LCODE_VERSION,
      resolveEndpointOrigin: resolveCurrentLCodeEndpointOrigin,
      onRefreshResult: (event) => {
        if (event.result === "updated")
          providerConfigLog.info(undefined, "LCode Built-in CDN 配置已更新", event);
        else providerConfigLog.debug(undefined, "LCode Built-in 刷新检查", event);
      },
      fetchRelease: (endpointOrigin, signal) =>
        fetchLCodeBuiltinRemoteRelease({
          apiClient,
          endpointOrigin,
          signal,
          appVersion: LCODE_VERSION,
          platform: clientConfigPlatform,
        }),
    },
    onLCodeBuiltinRefreshError: (error) => {
      providerConfigLog.warn(
        undefined,
        "LCode Built-in Config 远端刷新失败",
        describeProviderProvisioningFailure("provider-runtime", error),
      );
    },
    onLCodeBuiltinRecovery: (event) => {
      providerConfigLog.warn(
        undefined,
        event.recovered === "disk"
          ? "LCode Built-in 资源副本已恢复"
          : "LCode Built-in 资源副本无法写回，正在使用已验证的内存基线",
        event,
      );
    },
    onPersonalConfigRecovery: (event) => {
      providerConfigLog.warn(
        undefined,
        "Personal Provider Config 加载失败，已保留磁盘状态并以内存空配置降级",
        {
          failure: describeProviderProvisioningFailure("provider-runtime", event.error),
        },
      );
    },
    onPersonalConfigPollingError: (error) => {
      // 轮询错误只在进入失败状态时回调一次；下一轮仍会自行重试，避免持续故障刷盘。
      providerConfigLog.warn(undefined, "Personal Provider Config 轮询暂时失败，将继续重试", {
        failure: describeProviderProvisioningFailure("provider-runtime", error),
      });
    },
    // 已发布 config.json 保存的是 LCode 用户配置；清理第三方 ACP 不能移除这条升级路径。
    // Repository 仅在新 Personal 配置不存在时导入，并保留旧文件以便回滚。
    readLegacyProviders: () => readLegacyLCodeConfigProviders(),
  });
  const accountProviderConfigSource = new AccountProviderService({
    configSource: providerConfigRuntime.configService,
    resolve: createAccountProviderConfigResolver(async () => []),
  });
  const modelSelectionConfiguredDefaultSource = new NodeModelSelectionConfigRepository({
    personalRepository: providerConfigRuntime.personalRepository,
  });
  const providerProvisioningSource = createProviderProvisioningSource({
    personalRepository: providerConfigRuntime.personalRepository,
    settingService,
    credentialFilePath: resolveCredentialFilePath(resolveAppConfigDir()),
    personalConfigFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
  });
  const providerProvisioningDisposers = [
    providerConfigRuntime.configService.onDidChange((reason) => {
      // 每个 Window Host 都会轮询同一文件；只把本进程成功提交的 updated
      // 作为同步触发，避免其它 Host 的 poll-changed 把一次保存重复计入多个代际。
      if (reason === "personal:updated") {
        options.onProviderProvisioningSourceChanged?.("personal-config");
      }
    }),
    settingService.onDidUpdate((event) => {
      if (
        event.keys.includes("providerFamilyDomain") ||
        event.keys.includes("providerFamilyConnectionSelections")
      ) {
        options.onProviderProvisioningSourceChanged?.("account-settings");
      }
    }),
  ];
  let providerConnectivityAgentService:
    | Pick<ILCodeAgentService, "testModelConnectivity" | "getProviderUsageStats">
    | undefined;
  // 修复：SSH 原先只读远端账号库，导致本机 OAuth 供应商缺席；只注入公开目录与请求桥，授权仍由本机唯一 owner 管理。
  const remoteProviderAccounts =
    isDesktopAttachedRemote && options.providerAccountRelayEnabled
      ? new RemoteProviderAccounts({
          readRouting: async (channelId) =>
            (await providerConfigRuntime.configService.read()).personalProviders.get(
              oauthProviderId(channelId),
            )?.routing,
        })
      : undefined;
  let providerRuntimeRef: ProviderRuntime | undefined;
  const providerAccounts =
    remoteProviderAccounts ??
    new ProviderAccounts({
      readUsage: async (request) => {
        if (!providerConnectivityAgentService) throw new Error("provider_usage_unavailable");
        return providerConnectivityAgentService.getProviderUsageStats(request);
      },
      readRouting: async (channelId) =>
        (await providerConfigRuntime.configService.read()).personalProviders.get(
          oauthProviderId(channelId),
        )?.routing,
      onChannelEmptied: async (channelId) => {
        const providerId = oauthProviderId(channelId);
        // 根因：OAuth 渠道保存代理、路由或模型覆盖时会在 personal config 写入稀疏 oauth:<channelId>；
        // 删除最后一个账号后若不清理，代理配置会被残留引用锁死（PROXY_PROFILE_IN_USE），且执行策略残留。
        const config = await providerConfigRuntime.configService.read();
        if (hasPersonalProviderState(config, providerId)) {
          if (providerRuntimeRef) {
            await providerRuntimeRef.providerSettings.deletePersonalProvider(providerId);
          } else {
            await providerConfigRuntime.configService.deletePersonalProvider(providerId);
          }
        }
        const settings = await settingService.get();
        if (settings.providerExecutionPolicy?.providers?.[providerId]) {
          await settingService.update({
            providerExecutionPolicy: { providers: { [providerId]: {} } },
          });
        }
      },
      credentials: credentialService,
      lockPath: join(resolveAppConfigDir(), "oauth-provider-accounts"),
      watchFile: join(resolveAppConfigDir(), "credentials.json"),
      oauthPluginRoot:
        options.serviceAuthorityMode === "desktop-local"
          ? join(resolveAppConfigDir(), "oauth-plugins")
          : undefined,
      network: providerAccountNetwork(providerConfigRuntime.configService, settingService),
    });
  const combinedAccountProviderSource = createProviderAccountsSource(
    accountProviderConfigSource,
    providerAccounts,
  );
  const providerRuntime = createProviderRuntimeFromConfigRuntime({
    configRuntime: providerConfigRuntime,
    resolveDefaultNetwork,
    accountSource: combinedAccountProviderSource,
    modelSelectionConfiguredDefaultSource,
    disposeModelSelectionConfiguredDefaultSource: () =>
      modelSelectionConfiguredDefaultSource.dispose(),
    testConnectivity: createProviderSettingsConnectivityTester({
      testModelConnectivity: async (input) => {
        if (!providerConnectivityAgentService) {
          throw new Error("Agent Service 尚未完成模型连通性测试装配");
        }
        return providerConnectivityAgentService.testModelConnectivity(input);
      },
    }),
    disposeAccountSource: () => {
      return providerAccounts.dispose();
    },
  });
  providerRuntimeRef = providerRuntime;
  // mcpSync 里引用 lcodeAgentService 的闭包是惰性调用，声明顺序不影响初始化。
  const skillsService = createSkillsService({ isDesktopRuntime: true });
  const mcpSyncService = createMcpSyncService({
    // mcp/list 的 host 消费点收拢到 mcpSync 服务；真实状态检查仍在 agent 进程。
    listMcpServerStatuses: (params) => lcodeAgentService.listMcpServerStatuses(params),
  });
  const pluginSyncService = createPluginSyncService();
  const subagentsService = createSubagentsService({
    isDesktopRuntime: true,
  });
  // 只要当前进程已经装配 Provider Runtime，就由该 Environment 自己的 Selection View
  // 决定执行就绪状态。Desktop-attached remote 也读取远端自己的 Config/Account Facts。
  const modelSelectionReadinessSource = providerRuntime.modelSelection;
  const agentAccountProviderConfigSource = combinedAccountProviderSource;
  // ===== Computer Use Helper lifecycle 层（port 自 feat）=====
  // 根因修复：app 启动时预 spawn 的 agent 早于 broker ready → buildCuaProductHelperAgentEnv 在
  // 1s grace 内拿不到 ready helper → 返回 BROKER_UNAVAILABLE → 那些 agent 的 computer-use MCP
  // server fail-closed。之后开对话复用这些 Agent 时，Helper lifecycle 不得触发 Agent 重建。
  // 约束：① 有界 spawn grace（1s 后 fail-closed，不等待完整 health budget）；② lifecycle coordinator 懒获取 +
  // 代际 fence（dispose 仅来自显式 workspace 生命周期）；③ 不创建定时健康探测，checkHealth 只在
  // CUA spawn/resolve 等按需边界执行；④ Helper restart 尽可能复用 host transport，既有 Agent
  // 的 session、进程与 MCP stream 保持不变。
  const cuaProductHelperWorkspaceRegistry = new CuaProductHelperWorkspaceRegistry();
  // createDefaultCuaProductHelper() 在 lcodeAgentService 存在之前就要组装 resolver，
  // 但"是否有活跃 turn"这个信号只有 lcodeAgentService 建好之后才能查询。用前向引用占位——resolver 真正
  // 调用 hasActiveTurn() 发生在后续某次 resolveMcpServers（异步），那时 hasActiveTurnRef 早已被赋值。
  // 先用前向引用连接 agent service 的 CUA turn tracker，避免在活跃 CUA 请求中途重启 Helper；
  // service 创建完成后再赋值。Helper recovery 始终不能回收 Agent。
  let hasActiveTurnRef: (() => boolean) | undefined;
  const isCuaEnabledForContext = (context?: CuaProductMcpServerResolverContext): boolean =>
    // internal feature 只为开发路径 bypass 持久化配置；正式产品由官方插件 workspace
    // enablement 决定。插件 discovery 始终保留，不再把缺省关闭误作“插件不存在”。
    isLCodeCuaInternalFeatureEnabled(process.env) ||
    isOfficialCuaPluginEnabledForWorkspace({
      env: process.env,
      workingDirectory: context?.workspacePath,
    });
  const defaultCuaProductHelperLifecycle =
    new CuaHelperLifecycleManager<ManagedDefaultCuaProductHelper>(async (managed) => {
      await managed.helper.host.stop();
    });
  const createManagedDefaultCuaProductHelper = (
    context?: CuaProductMcpServerResolverContext,
  ): ManagedDefaultCuaProductHelper | undefined => {
    const helper = createDefaultCuaProductHelper({
      // 转发活跃-turn 查询（前向引用，lcodeAgentService 建好后赋值）。
      hasActiveTurn: () => hasActiveTurnRef?.() ?? false,
    });
    if (!helper) return undefined;

    // 健康检查保留在 spawn env / resolver request boundary，避免后台 timer 干扰其他模块。
    return {
      helper,
      ...(context ? { seedContext: context } : {}),
    };
  };
  let cuaHelperAcquireInFlightCount = 0;
  const getOrCreateDefaultCuaProductHelper = async (
    context?: CuaProductMcpServerResolverContext,
  ): Promise<DefaultCuaProductHelper | undefined> => {
    cuaHelperAcquireInFlightCount += 1;
    try {
      const managed = await defaultCuaProductHelperLifecycle.acquire({
        isAdmitted: () =>
          shouldCreateDefaultCuaProductHelper({
            serviceAuthorityMode: options?.serviceAuthorityMode,
            // 本地工作区也可带隔离身份；仅远程 identity 应阻止本地 Helper。
            hasRemoteWorkspaceIdentity: isRemoteWorkspaceIdentity(
              context?.workspaceIdentity?.trim() ?? "",
            ),
            hasInjectedResolver: Boolean(options?.cuaProductMcpServerResolver),
            hasBuiltInCuaPlugin: isCuaEnabledForContext(context),
          }),
        shouldRetainCurrent: shouldRetainDefaultCuaProductHelper,
        create: () => createManagedDefaultCuaProductHelper(context),
      });
      return managed?.helper;
    } finally {
      cuaHelperAcquireInFlightCount = Math.max(0, cuaHelperAcquireInFlightCount - 1);
    }
  };
  const isDefaultCuaProductHelperCurrent = (helper: DefaultCuaProductHelper): boolean =>
    defaultCuaProductHelperLifecycle.peek()?.helper === helper;

  const cuaPipSessionEnabled =
    ["darwin", "win32", "linux"].includes(process.platform) &&
    options?.serviceAuthorityMode === "desktop-local";
  const { connectDesktop, ...cuaPipSessionService } = createCuaPipSessionService({
    parentPort: options?.parentPort,
    enabled: cuaPipSessionEnabled,
    resolveCredentials: async () => {
      const helper = defaultCuaProductHelperLifecycle.peek()?.helper;
      // 根因：未开启 CUA 时无活跃 Helper 也无在途 acquire，旧返回 undefined 会让每次 >=30s 普通对话轮询 120 次并误报超时。
      if (!helper || !isDefaultCuaProductHelperCurrent(helper)) {
        return cuaHelperAcquireInFlightCount > 0 ? undefined : null;
      }
      const host = helper.host;
      // 已启动且未协商预览通道的旧 Helper 不会稍后补发地址，直接跳过，避免重复轮询。
      if (host.running && !host.pipSocketPath) return null;
      // 只有启动所有者已登记失败且没有在途启动时结束 PiP 等待，调用方超时仍可能恢复。
      if (
        !host.running &&
        cuaProductHelperAgentEnvRetryAt.has(host) &&
        !cuaProductHelperTrackedStart.has(host)
      )
        return null;
      // Helper 启动确认失败后，预留地址不再代表可尝试的 PiP transport。
      const transport =
        host.running && host.pipSocketPath && host.pluginAuthority
          ? {
              pipSocketPath: host.pipSocketPath,
              pluginAuthority: host.pluginAuthority,
              generation: host.generation,
            }
          : hasCuaProductHelperAgentEnvUnavailable(host)
            ? undefined
            : host.reservedTransport;
      if (
        !transport?.pipSocketPath ||
        !transport.pluginAuthority ||
        !Number.isSafeInteger(transport.generation) ||
        (transport.generation ?? -1) < 0
      ) {
        return undefined;
      }
      return {
        pipSocketPath: transport.pipSocketPath,
        capability: transport.pluginAuthority,
        generation: transport.generation!,
      };
    },
  });
  createServiceLogger("cua-pip-session").info(undefined, "wiring resolved", {
    enabled: cuaPipSessionEnabled,
    platform: process.platform,
    serviceAuthorityMode: options?.serviceAuthorityMode ?? null,
    lifecycleWired: options?.serviceAuthorityMode === "desktop-local",
  });
  // Computer Use Helper macOS 权限状态服务：renderer 经 host RPC 查询当前 Helper 的运行态与权限，并在
  // 用户授权后从明确入口精确重启一次 Helper。重启**必须走 resolver.restart()**（不是裸 host.restart），
  // 因为 resolver 优先复用既有 socket/token；裸 host.restart() 可能 fresh 新凭据，使已有 Agent
  // 继续持有旧 transport，无法连接新的 broker。
  const cuaPermissionLogger = createServiceLogger("cua-permission");
  const cuaPermissionService: ICuaPermissionService = {
    async testWindowRead(workspacePath, workspaceIdentity, diagnosticOptions) {
      const pid = Number(process.env.LCODE_CUA_LAUNCHER_PID);
      if (
        !["win32", "linux", "darwin"].includes(process.platform) ||
        options?.serviceAuthorityMode !== "desktop-local" ||
        !workspacePath?.trim() ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        (workspaceIdentity?.trim() && isRemoteWorkspaceIdentity(workspaceIdentity.trim()))
      ) {
        return { ok: false, reason: "unavailable" };
      }
      const context = { workspacePath, workspaceIdentity };
      if (!isCuaEnabledForContext(context)) return { ok: false, reason: "unavailable" };
      try {
        const helper = await getOrCreateDefaultCuaProductHelper(context);
        if (!helper) return { ok: false, reason: "unavailable" };
        const transport = await helper.host.start();
        const { host, macPermissionHost } = helper;
        const isCurrent = () =>
          isDefaultCuaProductHelperCurrent(helper) &&
          host.running &&
          host.socketPath === transport.socketPath &&
          host.generation === transport.generation &&
          (host.pid === undefined || host.pid === transport.pid) &&
          isCuaEnabledForContext(context);
        if (isCurrent() && host.pipSocketPath) await connectDesktop();
        const hasMacPermissions = () =>
          hasMacDiagnosticPermissions(macPermissionHost, isCurrent, cuaPermissionLogger);
        return await diagnoseDesktopWindow({
          transport,
          pid,
          ...context,
          isCurrent,
          probeWindowCapture: diagnosticOptions?.probeWindowCapture === true,
          ...(process.platform === "darwin" ? { hasMacPermissions } : {}),
        });
      } catch (error) {
        return helperStartFailure(error);
      }
    },
    async getStatus(
      workspacePath: string,
      workspaceIdentity?: string,
      queryOptions?: CuaPermissionStatusQueryOptions,
    ): Promise<CuaPermissionStatusResult> {
      if (process.platform !== "darwin") {
        return {
          available: false,
          reason: "CUA permissions are only available on macOS.",
        };
      }
      const context = workspacePath ? { workspacePath, workspaceIdentity } : undefined;
      // 插件关闭只门控后续 Agent；权限页刷新不得进入 acquire，否则会把仍被已有 Agent 使用的 Helper 停掉。
      if (
        !shouldUseCuaPermissionService({
          cuaEnabled: isCuaEnabledForContext(context),
        })
      ) {
        return {
          available: false,
          reason: "LCode Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      // 权限页与 Agent 必须消费同一个受管 Host tuple；旧 standalone 分支会分别铸造
      // socket/capability，既无法认证也无法被生命周期 owner 回收。
      const helper = await getOrCreateDefaultCuaProductHelper(context);
      const host = helper?.macPermissionHost;
      if (!helper || !host || !isDefaultCuaProductHelperCurrent(helper)) {
        return {
          available: false,
          reason: "LCode Computer Use Helper is unavailable.",
        };
      }
      try {
        return await readMacCuaPermissionStatus(
          host,
          () => isDefaultCuaProductHelperCurrent(helper),
          cuaPermissionLogger,
          queryOptions,
        );
      } catch (error) {
        return {
          available: false,
          reason: `Could not read Computer Use Helper permission status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
    },
    async restartHelper(
      workspacePath: string,
      workspaceIdentity?: string,
      restartOptions?: CuaPermissionRestartOptions,
    ): Promise<CuaPermissionRestartResult> {
      if (process.platform !== "darwin") {
        return {
          ok: false,
          reason: "CUA permissions are only available on macOS.",
        };
      }
      const context = workspacePath ? { workspacePath, workspaceIdentity } : undefined;
      // 与 getStatus 一致：插件关闭时不触碰现有 Helper，避免设置页动作改变已有 Agent runtime。
      if (
        !shouldUseCuaPermissionService({
          cuaEnabled: isCuaEnabledForContext(context),
        })
      ) {
        return {
          ok: false,
          reason: "LCode Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      // 走 resolver.restart()，让 host 尽可能复用 transport；不得通过 disposeWorkspace
      // 重建正在运行的 Agent。
      const helper = await getOrCreateDefaultCuaProductHelper(context);
      const resolver =
        helper && helper.macPermissionHost && isDefaultCuaProductHelperCurrent(helper)
          ? helper.resolver
          : undefined;
      if (!resolver) {
        return {
          ok: false,
          reason: "LCode Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      try {
        if (restartOptions?.reason === "permission_granted") {
          await resolver.restartAfterPermissionGrant(restartOptions.onboardingSessionId);
        } else {
          await resolver.restart();
        }
        if (!helper || !isDefaultCuaProductHelperCurrent(helper)) {
          return {
            ok: false,
            reason: "LCode Computer Use lifecycle is disposed.",
          };
        }
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          reason: `Failed to restart LCode Computer Use: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
    },
  };
  const applicationConfigService = createApplicationConfigService({ apiClient });
  const worktreeOptions = {
    dataDir: join(resolveAppConfigDir(), "worktrees"),
    git: managedGitCommand,
  };
  const checkoutCoordinator = createCheckoutCoordinator(worktreeOptions);
  const runtimeEnvironmentHost = createRuntimeEnvironmentHost(
    join(resolveAppConfigDir(), "runtime-environments"),
    {
      serverRuntimeRoot: process.env.LCODE_SERVER_RUNTIME_ROOT,
      hasProcessOwner: (owner) => lcodeAgentService[runtimeProcessOwnerRegistry](owner),
      removeResourceDirectory: options.removeRuntimeResourceDirectory,
      resolveEnv: async () => {
        const settings = await settingService.get();
        const network =
          isDesktopAttachedRemote && options.remoteAgentNetwork
            ? options.remoteAgentNetwork
            : { httpProxy: settings.httpProxy, noProxy: settings.httpProxyNoProxy };
        return {
          ...process.env,
          ...buildAgentRuntimeEnv({
            httpProxy: network.httpProxy,
            noProxy: network.noProxy,
            caCertPath: settings.httpProxyCaCertPath,
          }),
          ...(settings.httpProxyCaCertPath ? { SSL_CERT_FILE: settings.httpProxyCaCertPath } : {}),
        };
      },
      acquireWriter: async (params) => {
        const lease = await checkoutCoordinator.acquire({ ...params, mode: "exclusive" });
        return () => checkoutCoordinator.release(lease);
      },
      publishInvalidation: (event) => {
        void broadcastService
          .send({ channel: "state:runtime-environment", payload: event })
          .catch(() => {});
      },
    },
  );
  const { service: runtimeEnvironmentService, consumers: runtimeEnvironmentConsumers } =
    runtimeEnvironmentHost;
  const runtimeEnvironmentInvalidations = broadcastService.onMessage((message) => {
    if (message.channel === "state:runtime-environment")
      runtimeEnvironmentHost.acceptInvalidation(message.payload);
  });
  const fileWatcherService = createFileWatcherService({
    assertWatchAllowed: (path) => worktreeService.assertFileWatchAdmission(path),
  });
  const worktreeResourceLogger = createServiceLogger("worktree-resources");
  const worktreeService: ReturnType<typeof createWorktreeService> = createWorktreeService({
    memberReuse: {
      admit: (request, binding, register) =>
        projectExecutionSetService.admitMemberSession(request, binding, register),
      assert: (binding) => projectExecutionSetService.assertMemberExecution(binding),
    },
    ...worktreeOptions,
    coordinator: checkoutCoordinator,
    ...createWorktreeRuntimePorts({
      host: runtimeEnvironmentHost,
      coordinator: checkoutCoordinator,
      worktrees: () => worktreeService,
      agents: () => lcodeAgentService,
      stopWorktreeExecution: async (binding) => {
        const resources: [string, () => Promise<void>][] = [
          [
            "terminals",
            () =>
              terminalService.stopCheckoutAndWait({
                workspacePath: binding.checkoutPath,
                workspaceIdentity: binding.workspaceIdentity,
              }),
          ],
          ["agents", () => lcodeAgentService[worktreeExecutionOwner](binding)],
          ["file-watchers", () => fileWatcherService.stopPathAndWait(binding.checkoutPath)],
        ];
        const results = await Promise.allSettled(
          resources.map(async ([resource, stop]) => {
            const started = Date.now();
            const fields = { bindingId: binding.id, checkoutPath: binding.checkoutPath, resource };
            try {
              await stop();
              worktreeResourceLogger.info(undefined, "Worktree resource release completed", {
                ...fields,
                durationMs: Date.now() - started,
              });
            } catch (error) {
              worktreeResourceLogger.warn(undefined, "Worktree resource release failed", {
                ...fields,
                durationMs: Date.now() - started,
                error: error instanceof Error ? error.message : String(error),
              });
              throw error;
            }
          }),
        );
        const failed = results.find((result) => result.status === "rejected");
        if (failed?.status === "rejected") throw failed.reason;
      },
    }),
    // 源组合提交已持有源 checkout 许可；通过同一 Git owner 执行，避免再次申请导致自锁。
    commitSource: (request) => rawGitService.commit(request),
    removeDirectory: async (path) => {
      // Git 可能已解除登记但保留残留目录；物理清理前仍需收口本 Host 的监听句柄。
      await fileWatcherService.stopPathAndWait(path);
      await (
        options.removeWorktreeDirectory ??
        ((target) =>
          rm(target, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          }))
      )(path);
    },
    collectDiscardSessions: async (binding) => {
      const result = await lcodeAgentService.cleanupWorktreeSessions({
        workspacePath: binding.originalWorkspacePath,
        workspaceIdentity: binding.originalWorkspaceIdentity,
        cleanup: {
          executionBindingId: binding.id,
          executionSetId:
            binding.ownerRef?.kind === "executionSet" ? binding.ownerRef.executionSetId : undefined,
          originWorkspacePath: binding.originalWorkspacePath,
          originWorkspaceIdentity: binding.originalWorkspaceIdentity,
          workspacePath: binding.workspacePath,
          workspaceIdentity: binding.workspaceIdentity,
          closeSessions: true,
          seedSessionIds: binding.deletion?.sessionIds,
        },
      });
      return result.sessionIds;
    },
    discardSessions: async (binding, sessionIds) => {
      await lcodeAgentService.cleanupWorktreeSessions({
        workspacePath: binding.originalWorkspacePath,
        workspaceIdentity: binding.originalWorkspaceIdentity,
        cleanup: {
          executionBindingId: binding.id,
          executionSetId:
            binding.ownerRef?.kind === "executionSet" ? binding.ownerRef.executionSetId : undefined,
          originWorkspacePath: binding.originalWorkspacePath,
          originWorkspaceIdentity: binding.originalWorkspaceIdentity,
          workspacePath: binding.workspacePath,
          workspaceIdentity: binding.workspaceIdentity,
          sessionIds,
        },
      });
      if (binding.environmentRef) {
        await runtimeEnvironmentConsumers.releaseSessionsAfterDeletion({
          workspacePath: binding.checkoutPath,
          environmentId: binding.environmentRef.environmentId,
          bindingId: binding.id,
          sessionIds,
        });
      }
      const finalize = lcodeTaskService[finalizeRemovedProjectTasks];
      await finalize(
        {
          workspacePath: binding.originalWorkspacePath,
          workspaceIdentity: binding.originalWorkspaceIdentity,
        },
        sessionIds,
      );
      const { workspacePath, workspaceIdentity } = binding;
      await finalize({ workspacePath, workspaceIdentity }, sessionIds);
    },
  });
  const terminalService = createTerminalService({
    settingService,
    runtimeEnvironment: createRuntimeTerminalEnvironment({
      worktrees: worktreeService,
      environments: runtimeEnvironmentService,
      consumers: runtimeEnvironmentConsumers,
    }),
  });
  const publicRuntimeEnvironmentService = createPublicRuntimeEnvironmentService(
    runtimeEnvironmentService,
    {
      worktrees: worktreeService,
      mapBindingScope: true,
      prepareOverride: (params, binding) =>
        prepareBoundRuntime({
          host: runtimeEnvironmentHost,
          worktrees: worktreeService,
          params,
          binding,
        }),
    },
  );
  const projectExecutionSetService: ReturnType<typeof createProjectExecutionSetService> =
    createProjectExecutionSetService({
      dataDir: join(resolveAppConfigDir(), "project-execution-sets"),
      worktrees: worktreeService,
      selectArchiveSessions: async (snapshot) => {
        const ids: string[] = [];
        for (const session of snapshot.sessions) {
          // 成员复用会话保留独立项目来源，不能按整组主目录查询或修改其可见性。
          const scope = session.memberScope ?? snapshot.origin;
          const archived = new Set(
            (await lcodeTaskService.listArchivedTasks(scope)).map((task) => task.taskId),
          );
          const meta = await lcodeTaskService.getTaskMeta({
            ...scope,
            taskId: session.sessionId,
          });
          if (meta && !meta.locked && !archived.has(session.sessionId)) ids.push(session.sessionId);
        }
        return ids;
      },
      setSessionsArchived: async (snapshot, archived) => {
        for (const taskId of snapshot.archiveSessionIds ?? []) {
          const scope =
            snapshot.sessions.find((session) => session.sessionId === taskId)?.memberScope ??
            snapshot.origin;
          await setProjectMemberTaskArchived(lcodeTaskService, { ...scope, taskId }, archived);
        }
      },
      deleteSessions: async (snapshot) => {
        const taskIds = new Set([
          ...snapshot.sessions.map((session) => session.sessionId),
          ...(snapshot.archiveSessionIds ?? []),
        ]);
        for (const taskId of taskIds) {
          // 原有 binding discard 可能已删除会话；归属来自 owner 持久化的 scoped session journal，原始 task-index 不含 executionSetRef。
          const scope =
            snapshot.sessions.find((session) => session.sessionId === taskId)?.memberScope ??
            snapshot.origin;
          await lcodeTaskService[finalizeRemovedProjectTasks](scope, [taskId]);
        }
      },
      stopSessions: async (snapshot) => {
        const sessionIds = snapshot.sessions
          .filter((session) => session.status !== "released")
          .map((session) => session.sessionId);
        for (const sessionId of sessionIds) {
          // 中文依据：close 的 false 表示未取得停止证明，不能先释放多仓库目录再让后台执行继续写入。
          if (
            !(await lcodeAgentService.closeSession({
              ...(snapshot.sessions.find((session) => session.sessionId === sessionId)
                ?.memberScope ?? snapshot.origin),
              sessionId,
              resourceRelease: true,
            }))
          )
            throw new Error(`Session did not confirm closure: ${sessionId}`);
        }
        return { stopped: true, sessionIds };
      },
    });
  const gitSourceDirectories: Parameters<typeof createHostGitCredentialResolver>[1] = async (
    scope,
    sessionId,
  ) => {
    if (scope.executionSetRef) {
      const context = await projectExecutionSetService.resolveContext({
        ...scope.executionSetRef.origin,
        executionSetId: scope.executionSetRef.executionSetId,
        sessionId,
      });
      return context.context.members.map((member) => member.workspacePath);
    }
    if (scope.executionBindingId || scope.workspaceIdentity?.trim()) return [scope.workspacePath];
    return (
      findLocalProjectForWorkspace((await settingService.get()).localProjects, scope.workspacePath)
        ?.sourceFolderPaths ?? [scope.workspacePath]
    );
  };
  const fileService = createFileService({
    workspaceFileSearchFilter: options?.workspaceFileSearchFilter,
  });
  const lcodeAgentService = createLCodeAgentService({
    resolveProjectPromptConfig: createProjectPromptResolver(
      fileService,
      settingService,
      isDesktopAttachedRemote ? () => services : undefined,
    ),
    resolveGitCredential: createHostGitCredentialResolver(gitManagementOwner, gitSourceDirectories),
    resolveGitContext: createHostGitContextProvider(gitManagementOwner, gitSourceDirectories),
    resolveGitAccount: createHostGitAccountOperator(gitManagementOwner, gitSourceDirectories),
    resolveOAuthRequestAuth: async ({
      channelId,
      providerId,
      modelId,
      sessionId,
      workspaceKey,
      routingInvocation,
    }) => {
      if (oauthProviderId(channelId) !== providerId)
        throw new Error("OAuth provider identity mismatch");
      return providerAccounts.resolveRequestAuth(
        channelId,
        modelId,
        undefined,
        JSON.stringify([workspaceKey, sessionId]),
        routingInvocation,
      );
    },
    resolveDesktopApiEgress: remoteProviderAccounts
      ? async ({ providerId, modelId }) => {
          await providerRuntime.start();
          const config = await providerConfigRuntime.configService.read();
          const target = await prepareRemoteApiRelayTarget({
            provider: providerRuntime.registryService.getProvider(providerId),
            modelId,
            configuredNetwork: config.personalProviders.get(providerId)?.network,
            readDefaultNetwork: async () => {
              const settings = await settingService.get();
              return { httpProxy: settings.httpProxy, noProxy: settings.httpProxyNoProxy };
            },
          });
          return target ? remoteProviderAccounts.resolveDesktopApiEgress(target) : undefined;
        }
      : undefined,
    worktreeService,
    projectExecutionSetService,
    assertWorktreeExecutionAdmission: (scope) => worktreeService.assertExecutionAdmission(scope),
    runtimeEnvironmentService,
    runtimeEnvironmentPublicService: publicRuntimeEnvironmentService,
    runtimeEnvironmentConsumers,
    ...(agentAccountProviderConfigSource
      ? { accountProviderConfigSource: agentAccountProviderConfigSource }
      : {}),
    accountRequestAuthService,
    ...(modelSelectionReadinessSource ? { modelSelectionReadinessSource } : {}),
    authorizeLocalMediaPreviewPath: options?.authorizeLocalMediaPreviewPath,
    // 这里不按 serviceAuthorityMode 裁剪——SSH/WSL/Docker 的 desktop-attached-remote Host
    // 是它自己那些 workspace 的唯一裁决者，灰度开启时远程 workspace 同样提供工作流。
    resolveDynamicWorkflowClientConfig: () =>
      applicationConfigService.getDynamicWorkflowClientConfig(),
    commandResolver: options?.lcodeAgentCommandResolver,
    presentationSurface: resolveLCodeAgentPresentationSurface({
      runtimeSurface: options?.agentRuntimeContext?.runtimeSurface,
      serviceAuthorityMode: options?.serviceAuthorityMode,
      desktopContextPromptEnabled,
    }),
    onAutomationManualRunRequested: options?.onAutomationManualRunRequested,
    // createLocalServices 虽然暴露了 reporter 注入点，旧装配却没有继续传给
    // LCodeAgentProcessManager，导致 host 永远不向 main 上报 Agent spawn/exit，进程监控器
    // 因而看不到实际运行的 Agent，也无法验证只读到可写升级是否复用同一进程。
    processLifecycleReporter: options?.processLifecycleReporter,
    spawnFallbackCwd: options?.lcodeAgentSpawnFallbackCwd,
    // browser-use：host→main 执行桥透传给 agent service 的 onRequest browserExecute 路由。
    browserControlExecutor: options?.browserControlExecutor,
    // 官方 Server MCP 身份头：host 是唯一身份权威，Agent 经反向请求索取。
    // Provider 存在性读取正式 Model Selection View；不恢复旧 Provider Snapshot。
    officialMcpAuthHeadersResolver: createOfficialMcpAuthHeadersResolver({
      credentialService,
    }),
    // host 是身份权威边界：provenance/origin 必须在这里再校验一次，不能只依赖 agent
    // adapter 的 fetch wrapper。判定实现与 CLI 侧共用 @lcode/shared 的同一份，避免分叉。
    // origin 解析复用 resolveCurrentLCodeEndpointOrigin，包含 settings 覆盖。
    // dev 开关必须同样传入，否则本地自测会被 host 单方面拒绝。
    officialMcpTrustedOrigins: createOfficialMcpTrustedOriginRegistry({
      devTrustedOriginsRaw: process.env[OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV],
      resolveLCodeApiOrigin: resolveCurrentLCodeEndpointOrigin,
    }),
    cuaOperationStateReporter: shouldEnableCuaOperationStateReporter({
      serviceAuthorityMode: options?.serviceAuthorityMode,
      hasReporter: Boolean(options?.cuaOperationStateReporter),
    })
      ? options?.cuaOperationStateReporter
      : undefined,
    // LCode 只发布 turn/session 事实；面板 terminal policy 由 producer coordinator 决定。
    ...(options?.serviceAuthorityMode === "desktop-local"
      ? {
          onCuaPipSessionLifecycle: (_workspace, event) => {
            void cuaPipSessionService.publishLifecycle(event);
          },
        }
      : {}),
    // 设置页的 HTTP 代理、No Proxy + 自定义 CA 按 spawn 时读取注入 agent 子进程 env，
    // 覆盖模型 API / MCP / Bash 出口流量并信任用户显式配置的证书；改动后下次启动 agent 生效。
    resolveSpawnEnv: async (context) => {
      const [settings] = await Promise.all([settingService.get(), providerRuntime.start()]);
      // 内置 Subagent 的旧覆盖必须在 CLI 独立读取之前导入，不能等待设置页操作。
      await subagentsService.prepareRuntimeState();
      const agentNetwork =
        isDesktopAttachedRemote && options?.remoteAgentNetwork
          ? options.remoteAgentNetwork
          : {
              httpProxy: settings.httpProxy,
              noProxy: settings.httpProxyNoProxy,
            };
      // 与 helper 创建同一个门控（isCuaEnabledForContext：dev/internal 特性 OR 官方插件 enablement），
      // 避免 dev mode 下 helper 建了但 resolveSpawnEnv 漏注入 broker env 的割裂。
      const cuaPluginEnabled = isCuaEnabledForContext(context);
      // 所有平台都先取得 Local Host 的单一 owner；macOS 旧分支在没有 host 时自行铸造
      // socket/capability，却没有对应 launcher，runtime 会永久缓存一组无人监听的凭据。
      const peekedHelper = defaultCuaProductHelperLifecycle.peek()?.helper;
      const helper = !cuaPluginEnabled
        ? undefined
        : peekedHelper && isDefaultCuaProductHelperCurrent(peekedHelper)
          ? peekedHelper
          : await getOrCreateDefaultCuaProductHelper(context);
      // setting.get / 生命周期队列都可能跨过 host dispose。仅凭调用前的 enabled 会让延迟恢复的
      // resolveSpawnEnv 在 terminal fence 后重新启动 Helper；必须在真正构造 env 前校验代际。
      const cuaProductHelperHost =
        helper && isDefaultCuaProductHelperCurrent(helper) ? helper.host : undefined;
      // 等待 Helper 启动前登记。Registry 只记录尝试过 admission 的 workspace，
      // 供后续配置/生命周期 bookkeeping 使用；recovery 只清理 marker，不回收已有 Agent。
      cuaProductHelperWorkspaceRegistry.setEnabled(context, Boolean(cuaProductHelperHost));
      let cuaProductHelperEnv: Record<string, string> = {};
      if (cuaProductHelperHost && helper) {
        const candidateEnv = await buildCuaProductHelperAgentEnv(
          cuaProductHelperHost,
          createServiceLogger("cua-product-helper"),
        );
        // host.start/checkHealth 也会 await；dispose 可能在这段等待中同步落 terminal fence。
        // 返回 spawn env 前二次核对代际，失效时显式标成 unavailable，绝不把已回收 tuple 交给晚到 Agent。
        if (isDefaultCuaProductHelperCurrent(helper)) {
          cuaProductHelperEnv = candidateEnv;
        } else {
          cuaProductHelperWorkspaceRegistry.setEnabled(context, false);
          cuaProductHelperEnv = {
            [BROKER_UNAVAILABLE_ENV]: "broker_unavailable: helper lifecycle is disposed",
          };
        }
      } else if (cuaPluginEnabled) {
        cuaProductHelperEnv = {
          [BROKER_UNAVAILABLE_ENV]: defaultCuaProductHelperLifecycle.disposed
            ? "broker_unavailable: helper lifecycle is disposed"
            : "broker_unavailable: managed Helper host is unavailable",
        };
      }
      const telemetryEnv = getCapturedLCodeAgentTelemetryEnv();
      const telemetryConfigured = Boolean(
        telemetryEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || telemetryEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
      );
      const telemetryProfile = telemetryConfigured
        ? await oauthCredentialRepo.loadActiveUserProfile().catch(() => null)
        : null;
      const telemetryDeviceMid = telemetryConfigured
        ? options?.agentRuntimeContext?.getDeviceMid?.()?.trim()
        : undefined;
      // Host 是旧配置迁移的唯一写入者。Agent spawn 前等待初始化完成，避免 Worker
      // 先拿到尚不存在的 provider_config.json 并发布短暂空 Registry。
      await providerConfigRuntime.start();
      return {
        ...buildAgentRuntimeEnv({
          httpProxy: agentNetwork.httpProxy,
          noProxy: agentNetwork.noProxy,
          caCertPath: settings.httpProxyCaCertPath,
        }),
        // 把 host 解析出的权威 origin（含 settings 覆盖）下发给 agent，否则 agent 侧只按
        // env 推导，test env + 自定义端点时两侧信任判定的输入分叉、官方 MCP 整体 fail closed。
        ...buildAgentEndpointOriginEnv(await resolveCurrentLCodeEndpointOrigin()),
        // broker 凭据（socket/token）注入 agent spawn env，让内置 lcode-cua plugin 的
        // computer-use MCP server 经 __lcode-plugin-host 恢复 token 后连上 broker。
        // 上面 cuaProductHelperEnv 已完成代际校验与 unavailable 兜底，取代 staging 侧
        // 直接调用 buildCuaProductHelperAgentEnv 的旧路径。
        ...cuaProductHelperEnv,
        ...buildAgentTelemetrySpawnEnv({
          deviceMid: telemetryDeviceMid,
          runtimeSurface: options?.agentRuntimeContext?.runtimeSurface ?? "remote_workspace_host",
          telemetryEnv,
          userId: telemetryProfile?.id,
        }),
        ...createNodeProviderRuntimePathEnv({
          // Built-in Active 路径按当前 Endpoint 隔离，不能通过同步的固定路径
          // getter 读取；Agent spawn 必须等待本轮 Endpoint Source 完成解析和物化。
          lcodeBuiltinFilePath: await providerConfigRuntime.resolveLCodeBuiltinActiveFilePath(),
          personalFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
        }),
      };
    },
    ...(isDesktopAttachedRemote
      ? { sessionRuntimePreferencesAuthority: "external" as const }
      : {
          sessionRuntimePreferencesAuthority: "local" as const,
          resolveSessionRuntimePreferences: async (scope, projectWorkspace) => {
            // 预算已统一，不能把可选远端配置作为本地/手机 shared-host 建会话的前置条件。
            const settings = await settingService.get();
            return {
              ...buildLocalSessionRuntimePreferences(settings, scope),
              ...(scope === "project-admission" && projectWorkspace
                ? { projectContext: buildProjectContextSnapshot(settings, projectWorkspace) }
                : {}),
            };
          },
        }),
  });
  providerConnectivityAgentService = lcodeAgentService;
  // Helper health probe 短暂超时不应在 Computer Use turn 中途回收 Agent。resolver 会把 restart
  // 推迟到下一个 request/turn 边界；若 broker 确实已失效，当前 turn 会自然失败并由下一次请求恢复。
  hasActiveTurnRef = () => lcodeAgentService.hasActiveCuaOperationTurn();
  // desktop-continuous UI 直接订阅 lcodeSessionService，绕开 LCode task adapter 的
  // mapServiceEvent 路径，导致 task_complete 永远不会写回 sqlite，侧边栏 spinner 不停。
  // 在 services 层装配一个共享的 taskIndexRepo + syncer，session 任意入口都会唤醒
  // shadow 订阅，把 runtime 终态收敛进 sqlite。
  const taskIndexRepo = new TaskIndexRepo();
  const lcodeTaskIndexSyncer = createLCodeTaskIndexSyncer({
    agentService: lcodeAgentService,
    taskIndexRepo,
  });
  // The plugin can be toggled at runtime. Do not let a previously created resolver continue
  // health-checking/restarting Helper after disable, and create it lazily after enable.
  // 动态 resolver：isPluginEnabled 与 helper 创建用同一个 isCuaEnabledForContext 门控（dev mode 一致），
  // 避免开发场景下 resolver pass-through 而 helper 已建的割裂。
  const defaultCuaProductMcpServerResolver = createDynamicCuaProductMcpServerResolver({
    isPluginEnabled: (context) => isCuaEnabledForContext(context),
    getResolver: async () => {
      // peek-only——resolver 属托管 host 体系，host 未建时返回 undefined（懒启动下
      // CUA 经 node_repl + 稳定 socket，不依赖此 resolver）；绝不在此 acquire。
      const helper = defaultCuaProductHelperLifecycle.peek()?.helper;
      return helper && isDefaultCuaProductHelperCurrent(helper) ? helper.resolver : undefined;
    },
    isResolverCurrent: (resolver) =>
      defaultCuaProductHelperLifecycle.peek()?.helper.resolver === resolver,
  });
  const cuaProductMcpServerResolver =
    options?.cuaProductMcpServerResolver ?? defaultCuaProductMcpServerResolver;
  const resolveWorkspaceSourceFolders = async (
    workspacePath: string,
    workspaceIdentity?: string,
  ) => {
    if (workspaceIdentity?.trim()) {
      return [workspacePath];
    }
    const settings = await settingService.get();
    return (
      findLocalProjectForWorkspace(settings.localProjects, workspacePath)?.sourceFolderPaths ?? [
        workspacePath,
      ]
    );
  };
  const lcodeSessionService = createLCodeSessionService({
    agentService: lcodeAgentService,
    taskIndexSyncer: lcodeTaskIndexSyncer,
    cuaProductMcpServerResolver,
    resolveWorkspaceSourceFolders,
  });
  const gitCommitMessageGenerator = new GitCommitMessageGenerator({
    currentModelProvider: {
      async readCurrentModel() {
        // Git sidecar 属于目标 Environment；初始模型直接读取同一 Host View，
        // 不再通过临时 Agent workspace state 反推模型与 reasoning。
        return (await providerRuntime.modelSelection.getView()).preferredSelection ?? null;
      },
    },
    textGenerator: {
      async generateText(params) {
        return await lcodeAgentService.generateWorkspaceText({
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          selection: params.selection,
          prompt: params.prompt,
          querySource: params.querySource,
        });
      },
    },
    logger: createServiceLogger("git-commit-message"),
  });
  const rawGitService = createGitService({
    commandProvider: managedGitCommand,
    checkoutCoordinator,
    reviewStateDataDir: join(resolveAppConfigDir(), "git-review-workspaces"),
    commitMessageGenerator: gitCommitMessageGenerator,
    mutationJournalReader: (params) => lcodeAgentService.getWorkspaceFileMutationJournal(params),
  });
  const gitService = withGitAuthenticationScope(
    coordinateGitCheckoutWrites(rawGitService, checkoutCoordinator),
  );
  // task wrapper 由 LCode task service adapter 提供；核心 session 状态由 LCode agent server 维护。
  const lcodeTaskService = createLCodeTaskServiceAdapter({
    lcodeAgentService,
    taskIndexRepo,
    taskIndexSyncer: lcodeTaskIndexSyncer,
    settingService,
    cuaProductMcpServerResolver,
    resolveWorkspaceSourceFolders,
  });
  const oauthService = createOAuthService(credentialService, {
    apiClient,
  });
  const lcodeJwtLogoutLogger = createServiceLogger("lcode-jwt-logout");
  lcodeJwtLogoutHandlerRef.current = (input, headers) => {
    // 条件退出本身已串行去重；不能丢弃等待旧候选期间到来的新凭据 401。
    void oauthService
      .logoutIfCurrentCredentialRequest(input, headers)
      .then((invalidated) => {
        // 401 分类后可能已完成新登录；只有队列内真正清理的旧会话才广播过期。
        if (invalidated) {
          void broadcastService.send({
            channel: LCODE_JWT_INVALID_BROADCAST_CHANNEL,
            payload: {},
          });
        }
      })
      .catch((error) => {
        lcodeJwtLogoutLogger.warn("LCode JWT logout failed", { error });
      });
  };
  // Desktop Host 曾从 Settings View 再扫描一次 Account Provider，既绕开
  // Registry 的 entitlement/executable 事实，也在多个套餐同时可见时无法唯一选择。
  // 闲时服务与 Host 派发必须共享同一个 Registry-backed 凭据解析闭包。
  const mediaPreviewService = createMediaPreviewService({
    fileService,
    authorizeLocalMediaPreviewPath: options?.authorizeLocalMediaPreviewPath,
    createLocalMediaPreviewUrl: buildLocalMediaPreviewUrl,
  });
  const conversationShareClient = new ConversationShareHttpClient({
    // 分享运行时始终走真实 API；测试/Mock 场景应在 service 单测或 Web fixture 中显式注入，
    // 不能让开发环境默认生成仅存在于进程内存的 mock-share 链接。
    apiClient,
    baseUrl: buildRuntimeLCodeApiUrl(process.env, "/api/v1"),
    tokenProvider: async (): Promise<string | null> => {
      const activeProvider = await oauthCredentialRepo.getActiveProvider();
      if (!activeProvider) {
        return null;
      }
      const tokenSet = await oauthCredentialRepo.loadTokenSet(activeProvider);
      return tokenSet?.lcodeJwtToken ?? tokenSet?.accessToken ?? null;
    },
  });
  const conversationShareService: IConversationShareServiceType = isDesktopAttachedRemote
    ? createUnsupportedConversationShareService({
        message: "Conversation publishing is not available for remote workspaces",
      })
    : new ConversationShareService({
        lcodeAgentService,
        lcodeSessionService,
        client: conversationShareClient,
        artifactSource: createLocalConversationShareArtifactSource(),
      });
  // services 集合建好后在 return 前统一登记进 sharedSqliteRepos 侧表
  const teams = createHostTeamChat(lcodeAgentService, lcodeTaskService, providerRuntime, options);
  const sqliteReposToClose: Array<{ close(): void }> = [teams, taskIndexRepo];
  const services = new ServiceCollection()
    .register(
      ISidebarOrganizationService,
      createSidebarOrganizationService(join(resolveAppConfigDir(), "sidebar-organization.json")),
    )
    .register(ITeamChatService, teams.service)
    .register(IFileService, fileService)
    .register(IMediaPreviewService, mediaPreviewService)
    .register(IGitService, gitService)
    .register(IGitManagementService, {
      getSnapshot: () => gitManagementOwner.getSnapshot(),
      mutate: (request) => gitManagementOwner.mutate(request),
      detect: () => gitManagementOwner.detect(),
      authorize: (request) => gitManagementOwner.authorize(request),
      getRepositoryAuthentication: (request) =>
        gitManagementOwner.getRepositoryAuthentication!(request),
      bindRepositoryAuthentication: (request) =>
        gitManagementOwner.bindRepositoryAuthentication!(request),
    })
    .register(IWorktreeService, createPublicWorktreeService(worktreeService))
    .register(
      IProjectExecutionSetService,
      createPublicProjectExecutionSetService(projectExecutionSetService),
    )
    .register(IRuntimeEnvironmentService, publicRuntimeEnvironmentService)
    .register(IGitCheckpointService, gitCheckpointService)
    .register(ISystemService, systemService)
    .register(ITerminalService, createPublicTerminalService(terminalService))
    .register(ISettingService, settingService)
    .register(IOnboardingRecordService, onboardingRecordService)
    .register(ICredentialService, credentialService)
    .register(IBroadcastService, broadcastService)
    .register(ILCodeTaskService, lcodeTaskService)
    .register(ILCodeAgentService, lcodeAgentService)
    .register(ILCodeSessionService, lcodeSessionService)
    .register(ICuaPermissionService, cuaPermissionService)
    .register(ICuaPipSessionService, cuaPipSessionService)
    .register(IConversationShareService, conversationShareService)
    .register(IFileWatcherService, createPublicFileWatcherService(fileWatcherService))
    .register(IOAuthService, oauthService)
    .register(IUsageStatsService, createUsageStatsService({ lcodeAgentService }))
    .register(IApplicationConfigService, applicationConfigService)
    .register(
      IClientConfigService,
      createClientConfigService({
        apiClient,
        resolveRequestContext: async () => ({
          endpointOrigin: await resolveCurrentLCodeEndpointOrigin(),
          appVersion: LCODE_VERSION,
          platform: `${process.platform}-${process.arch}`,
        }),
      }),
    )
    .register(IClientScenesService, createClientScenesService({ apiClient }))
    .register(ISkillsService, skillsService)
    .register(ISkillSyncService, createSkillSyncService())
    .register(IMcpSyncService, mcpSyncService)
    // 合并 MCP/Plugin Management 服务装配时误删了 plugin-sync 注册，
    // RemoteServiceAccess 仍会请求该频道，导致本地候选枚举超时、远端同步无法开始。
    .register(IPluginSyncService, pluginSyncService)
    .register(IPluginsService, createPluginsService({ isDesktopRuntime: true }))
    // 设置页插件管理薄服务——plugins/* 旧协议词的 host 侧唯一消费点。
    .register(IPluginManagementService, createPluginManagementService({ lcodeAgentService }))
    .register(ISubagentsService, subagentsService)
    .register(ICommandsService, createCommandsService({ isDesktopRuntime: true }))
    .register(
      IHooksService,
      createHooksService({
        grantWorkspaceHookTrust: (params) => lcodeAgentService.grantWorkspaceHookTrust(params),
      }),
    )
    .register(IMemoryService, createMemoryService({ settingService, worktreeService }))
    .register(ISettingsSyncService, createSettingsSyncService({ settingService }))
    .register(
      IFeedbackService,
      createFeedbackService({
        ...options?.feedback,
        apiClient,
        credentialService,
        oauthService,
      }),
    )
    .register(IPromptAttachmentTransferService, createLocalPromptAttachmentTransferService());

  const providerBackup =
    providerAccounts instanceof ProviderAccounts
      ? createProviderBackupSource({
          profileDir: resolveAppConfigDir(),
          personalFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
          personalRepository: providerConfigRuntime.personalRepository,
          accounts: getProviderAccountBackupPort(providerAccounts),
          credentials: credentialService,
          async validatePersonal(personal, providerIds) {
            const facts = await providerConfigRuntime.configService.read();
            for (const rule of personal.config.providerConfigRules.providerRules)
              if (
                providerIds.includes(rule.providerId) &&
                rule.templateId &&
                !facts.lcodeBuiltinProviderTemplates.has(rule.templateId)
              )
                throw new Error(
                  "A provider template required by the backup is unavailable on this Host",
                );
          },
          async refresh() {
            await providerAccounts.publishBackupAccounts();
            await providerRuntime.registryService.refresh("backup-restore");
          },
        })
      : null;
  void providerBackup?.ready.catch(() =>
    createServiceLogger("provider-backup").error(
      undefined,
      "Provider restore recovery failed; configuration access remains blocked",
    ),
  );
  const gitBackupOwner = createGitBackupService(join(resolveAppConfigDir(), "git-backup"), {
    commandProvider: managedGitCommand,
    credentialService,
    fetch: hostApiNetworkTransport.fetch,
    providerBackupSource: providerBackup?.port,
  });
  // 通用 Channel 会暴露实例方法；显式移除 Host 私有 dispose，避免远控调用关闭调度。
  const { dispose: disposeGitBackup, ...gitBackupService } = gitBackupOwner;
  services.register(IGitBackupService, gitBackupService);
  managedGitBackupDisposers.set(services, () => disposeGitBackup.call(gitBackupOwner));

  // 即使初始配置关闭也必须登记 lifecycle disposer：terminal fence 需要早于任意延迟 setting/acquire
  // 恢复，不能把"当前还没有 Helper"误当成"不需要生命周期所有者"。dispose 时串行 stop host。
  registerManagedCuaHelperHostForDispose(services, {
    stop: async () => {
      await defaultCuaProductHelperLifecycle.dispose();
    },
  });
  // 原因：Windows CUA Helper 是由 Host 直接拉起的内置插件守护进程，不经过 CLI process/childProcesses，过去漏传 PID 导致其在资源监控中被误归为“基础服务 -> LCode”。
  // 修复依据：把当前存活 Helper 的 PID 按 ServiceCollection 暴露给资源监控采样器，准确归入内置插件 computer-use。
  managedBuiltinPluginPidResolvers.set(services, () => {
    const pid = defaultCuaProductHelperLifecycle.peek()?.helper.host.pid;
    return typeof pid === "number" && pid > 0 ? new Map([[pid, "computer-use"]]) : new Map();
  });
  registerHostApiNetworkTransportForDispose(services, hostApiNetworkTransport);
  // disposer 注册完成后才排预热。若 createLocalServices 中途抛错，不能留下一个无人持有、却会在当前
  // 调用栈结束后才创建的高权限 Helper；若返回后立即 dispose，terminal fence 会先于 acquire 生效。
  // Helper 懒启动：不预热——Helper 由 SDK 首次 CUA 调用拉起（spawn env 注入
  // 稳定 socket），或用户显式授权流（restartHelper）拉起。启动即零 Helper 常驻。

  accountRequestAuthServices.set(services, accountRequestAuthService);
  providerRuntimes.set(services, providerRuntime);
  if (!isDesktopAttachedRemote) {
    registerVoiceInputOwner(services, () =>
      createVoiceInputHost({ providerRuntime, resolveDefaultNetwork }),
    );
  }
  if (remoteProviderAccounts) remoteProviderAccountRelays.set(services, remoteProviderAccounts);
  else providerAccountRelayOwners.set(services, providerAccounts as ProviderAccounts);
  providerProvisioningSources.set(services, providerProvisioningSource);
  providerProvisioningTriggerDisposers.set(services, providerProvisioningDisposers);
  services
    .register(IProviderAccountService, providerAccounts)
    .register(IProviderSettingsService, providerRuntime.providerSettings)
    .register(IModelSelectionService, providerRuntime.modelSelection);
  if (isDesktopAttachedRemote || options.providerProvisioningTargetEnabled === true) {
    services.register(
      IProviderProvisioningTargetService,
      createProviderProvisioningTarget({
        providerRuntime,
        personalRepository: providerConfigRuntime.personalRepository,
        accountProviderSource: accountProviderConfigSource,
        credentialService,
        settingService,
        personalConfigFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
        stateFilePath: join(resolveAppConfigDir(), "runtime", "provider", "provisioning.json"),
        listProvisioningCredentialKeys: () =>
          listProviderProvisioningCredentialKeys(resolveCredentialFilePath(resolveAppConfigDir())),
      }),
    );
  }
  const log = createServiceLogger("provider-runtime");
  void providerRuntime.start().then(
    () => {
      const snapshot = providerRuntime.registryService.getSnapshot()!;
      log.info("Provider Registry 已就绪", {
        configRevision: snapshot.sourceRevisions.config,
        providerCount: snapshot.registry.providers.length,
      });
    },
    (error: unknown) => {
      log.error(
        undefined,
        "Provider 配置事实初始化失败",
        describeProviderProvisioningFailure("provider-runtime", error),
      );
    },
  );

  // 见 sharedSqliteRepos 声明处注释：登记全部 sqlite 句柄，dispose 链统一关闭
  sharedSqliteRepos.set(services, sqliteReposToClose);
  managedGitAuthorizationDisposers.set(services, () => gitManagementOwner.dispose());
  managedTerminalOwners.set(services, terminalService);
  managedRuntimeEnvironmentDisposers.set(services, async () => {
    await runtimeEnvironmentHost.disposeAndWait();
    runtimeEnvironmentInvalidations.dispose();
  });
  return services;
}

export {
  createTelemetryUserIdLoader,
  createTelemetryAuthorizationLoader,
  createTelemetryMarketingParamsLoader,
} from "#src/foundation/telemetry/credentialLoaders.js";

function ownedDisposableServices(services: ServiceCollection) {
  return [
    { name: "terminal-service", service: services.getOptional(ITerminalService) },
    { name: "task-service", service: services.getOptional(ILCodeTaskService) },
    { name: "agent-service", service: services.getOptional(ILCodeAgentService) },
    { name: "session-service", service: services.getOptional(ILCodeSessionService) },
    { name: "file-watcher-service", service: services.getOptional(IFileWatcherService) },
  ].flatMap(({ name, service }) =>
    service !== undefined && ownsServiceResource(services, service) ? [{ name, service }] : [],
  );
}

/** 只接收已确认归当前 Host 所有的实例，不能在借用的 RPC 代理上探测本地清理方法。 */
function disposeOwnedService(instance: unknown, mode: "sync" | "wait"): void | Promise<void> {
  if (typeof instance !== "object" || instance === null) return;
  const service = instance as { disposeAll?(): void; disposeAllAndWait?(): Promise<void> };
  if (mode === "wait" && typeof service.disposeAllAndWait === "function")
    return service.disposeAllAndWait();
  if ("disposeAll" in service && typeof service.disposeAll === "function") service.disposeAll();
}

export function disposeServiceResources(services: ServiceCollection): void {
  for (const dispose of takeServiceResourceDisposers(services)) {
    try {
      void Promise.resolve(dispose()).catch((error) =>
        createServiceLogger("service-dispose").warn(undefined, "资源清理失败", error),
      );
    } catch (error) {
      createServiceLogger("service-dispose").warn(undefined, "资源清理失败", error);
    }
  }
  managedTerminalOwners.get(services)?.disposeAll();
  void managedRuntimeEnvironmentDisposers
    .get(services)?.()
    .catch((error) => {
      createServiceLogger("runtime-environment").warn("运行环境停止未确认", error);
    });
  managedGitBackupDisposers.get(services)?.();
  managedGitBackupDisposers.delete(services);
  managedGitAuthorizationDisposers.get(services)?.();
  managedGitAuthorizationDisposers.delete(services);
  // host process 退出前以前没有统一遍历本地服务做资源回收，
  // terminal/task wrapper 这类会拉起子进程的服务只能等宿主进程自己结束，时序上可能留下短暂残留。
  // 这里集中调用各服务的本地 disposeAll 钩子，把“退出 app = 回收所有托管资源”落成机械动作。
  const disposableServices = ownedDisposableServices(services);

  for (const { service } of disposableServices) {
    disposeOwnedService(service, "sync");
  }

  // 同步 best-effort：终止托管的 Computer Use Helper（不 await，避免阻断同步 dispose 路径）。
  const managedCuaHelperHost = managedCuaHelperHosts.get(services);
  if (managedCuaHelperHost) {
    void managedCuaHelperHost.stop().catch(() => {});
  }
  // 关闭共享 tasks-index sqlite 句柄（Windows 上悬着句柄会让后续目录清理撞 EBUSY）
  for (const repo of sharedSqliteRepos.get(services) ?? []) repo.close();
  sharedSqliteRepos.delete(services);
  providerRuntimes.get(services)?.dispose();
  for (const dispose of providerProvisioningTriggerDisposers.get(services) ?? []) dispose();
  providerProvisioningTriggerDisposers.delete(services);
  providerProvisioningSources.delete(services);
  providerAccountRelayOwners.delete(services);
  remoteProviderAccountRelays.delete(services);
  managedHostApiNetworkTransports.get(services)?.dispose();
}

export function disposeServiceResourcesAndWait(services: ServiceCollection): Promise<void> {
  return runServiceShutdown(services, (shutdown) =>
    drainProviderServiceResources(
      {
        runtime: shutdown.owner("provider-runtime", providerRuntimes.get(services)),
        hostNetwork: shutdown.owner(
          "host-api-network",
          managedHostApiNetworkTransports.get(services),
        ),
      },
      () => disposeLocalResources(services, shutdown),
    ),
  );
}

function disposeLocalResources(services: ServiceCollection, shutdown: ServiceShutdown) {
  const disposableServices = ownedDisposableServices(services);
  // 远端 collection 混有借用代理，只有显式拥有的本地实例可以探测 dispose 钩子。
  // 每一步独立结算，Agent 清理失败也必须继续关闭运行环境、Helper 和 SQLite。
  return shutdown.disposeLocal({
    consumers: [
      ...takeServiceResourceDisposers(services).map((run, index) => ({
        name: `local-subscription-${index}`,
        run,
      })),
      {
        name: "terminal-owner",
        run: () => managedTerminalOwners.get(services)?.disposeAllAndWait(),
      },
      { name: "git-backup", run: () => managedGitBackupDisposers.get(services)?.() },
      { name: "git-authorization", run: () => managedGitAuthorizationDisposers.get(services)?.() },
      ...disposableServices.map(({ service, name }) => ({
        name,
        run: () => disposeOwnedService(service, "wait"),
      })),
    ],
    stopHelper: () => managedCuaHelperHosts.get(services)?.stop(),
    storage: [
      {
        name: "runtime-environment",
        run: () => managedRuntimeEnvironmentDisposers.get(services)?.(),
      },
      ...(sharedSqliteRepos.get(services) ?? []).map((repo, index) => ({
        name: `sqlite-${index}`,
        run: () => repo.close(),
      })),
      ...(providerProvisioningTriggerDisposers.get(services) ?? []).map((run, index) => ({
        name: `provider-trigger-${index}`,
        run,
      })),
    ],
    release: () => {
      managedTerminalOwners.delete(services);
      managedGitBackupDisposers.delete(services);
      managedGitAuthorizationDisposers.delete(services);
      managedRuntimeEnvironmentDisposers.delete(services);
      managedCuaHelperHosts.delete(services);
      managedBuiltinPluginPidResolvers.delete(services);
      sharedSqliteRepos.delete(services);
      providerProvisioningTriggerDisposers.delete(services);
      providerProvisioningSources.delete(services);
      providerAccountRelayOwners.delete(services);
      remoteProviderAccountRelays.delete(services);
    },
  });
}

import {
  ProviderAccounts,
  getProviderAccountBackupPort,
} from "#src/domains/providers/model-provider/providerAccounts.js";
import { providerAccountNetwork } from "#src/domains/providers/model-provider/providerAccountNetwork.js";
import { IProviderAccountService } from "#src/domains/providers/model-provider/providerAccountService.js";
import {
  createProviderAccountsSource,
  oauthProviderId,
} from "#src/domains/providers/model-provider/providerAccountsSource.js";
import { ISidebarOrganizationService } from "#src/domains/workspace-git/sidebar-organization/contract.js";
import { createSidebarOrganizationService } from "#src/domains/workspace-git/sidebar-organization/node.js";
import { createHostTeamChat, ITeamChatService } from "#src/domains/session/team-chat/node.js";
