import type { IFileService } from "#src/foundation/file/file.js";
import type { IMediaPreviewService } from "#src/domains/desktop-integration/media-preview/mediaPreview.js";
import type { IGitService } from "#src/domains/workspace-git/git/git.js";
import type { IWorktreeService } from "#src/domains/workspace-git/worktree/contract.js";
import type { IRuntimeEnvironmentService } from "#src/domains/runtime-environment/environment/contract.js";
import type { IGitCheckpointService } from "#src/domains/workspace-git/git/gitCheckpoint.js";
import type { IGitBackupService } from "#src/domains/workspace-git/git-backup/gitBackup.js";
import type { ISystemService } from "#src/foundation/system/system.js";
import type { ITerminalService } from "#src/domains/terminal/terminal.js";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import type { IBroadcastService } from "#src/foundation/broadcast/broadcast.js";
import type { ILCodeTaskService } from "#src/domains/session/task-index/lcodeTaskService.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import type { ILCodeSessionService } from "#src/domains/session/session-rpc/lcodeSession.js";
import type { ICuaPermissionService } from "#src/domains/desktop-integration/cua-permission-broker/cuaPermissionService.js";
import type { IFileWatcherService } from "#src/foundation/file-watcher/fileWatcher.js";
import type { IOAuthService } from "#src/domains/providers/oauth/oauth.js";
import type { IProviderAccountService } from "#src/domains/providers/model-provider/providerAccountService.js";
import type {
  IModelSelectionService,
  IProviderSettingsService,
} from "#src/domains/providers/model-provider/providerFacadeServices.js";
import type { IUsageStatsService } from "#src/domains/session/usage-stats/usageStats.js";
import type { IApplicationConfigService } from "#src/domains/settings/application-config/applicationConfig.js";
import type { IClientConfigService } from "#src/domains/settings/client-config/clientConfig.js";
import type { IClientScenesService } from "#src/domains/settings/client-scenes/clientScenes.js";
import type { ISkillsService } from "#src/domains/extensions/skills/skills.js";
import type { ISkillSyncService } from "#src/domains/extensions/skill-sync/skillSync.js";
import type { IMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSync.js";
import type { IPluginSyncService } from "#src/domains/extensions/plugin-sync/pluginSync.js";
import type { IPluginsService } from "#src/domains/extensions/plugins/plugins.js";
import type { IPluginManagementService } from "#src/domains/extensions/plugins/pluginManagement.js";
import type { ISubagentsService } from "#src/domains/extensions/subagents/subagents.js";
import type { ICommandsService } from "#src/domains/extensions/commands/commands.js";
import type { IHooksService } from "#src/domains/extensions/hooks/hooks.js";
import type { IMemoryService } from "#src/domains/session/memory/memory.js";
import type { ISettingsSyncService } from "#src/domains/settings/settings-sync/settingsSync.js";
import type { IFeedbackService } from "#src/domains/desktop-integration/feedback/feedback.js";
import type { IPromptAttachmentTransferService } from "#src/domains/session/attachments/promptAttachmentTransfer.js";
import type { IWindowControllerService } from "#src/domains/desktop-integration/window-controller/windowController.js";
import type { IWindowWorkspaceService } from "#src/domains/desktop-integration/window-controller/windowWorkspace.js";
import type { WindowWorkspaceScope } from "@lcode/shared";
import type { IOnboardingRecordService } from "#src/domains/settings/onboarding/onboardingRecord.js";
import type { IConversationShareService } from "#src/domains/session/share/conversationShare.js";

/** UI 层消费的统一服务接口 */
export interface IServiceAccessor {
  readonly voiceInputService?: import("#src/domains/voice-input/contract.js").IVoiceInputService;
  readonly gitManagementService?: import("#src/domains/workspace-git/git-management/contract.js").IGitManagementService;
  readonly sidebarOrganizationService?: import("#src/domains/workspace-git/sidebar-organization/contract.js").ISidebarOrganizationService;
  readonly teamChatService?: import("#src/domains/session/team-chat/contract.js").ITeamChatService;
  readonly fileService: IFileService;
  readonly mediaPreviewService?: IMediaPreviewService;
  readonly gitService: IGitService;
  /** 旧 Host 不支持时保持 unavailable，不能在本机代替远端创建工作树。 */
  readonly worktreeService?: IWorktreeService;
  readonly projectExecutionSetService?: import("#src/domains/workspace-git/project-execution-set/contract.js").IProjectExecutionSetService;
  /** 托管运行环境（M1 起提供）；旧 wire/测试 double 可缺省，缺省=不支持托管。 */
  readonly runtimeEnvironmentService?: IRuntimeEnvironmentService;
  readonly gitCheckpointService: IGitCheckpointService;
  /** 旧 Host / 测试 double 可缺省；不可回退到其它文件系统的备份服务。 */
  readonly gitBackupService?: IGitBackupService;
  readonly systemService: ISystemService;
  readonly terminalService: ITerminalService;
  readonly settingService: ISettingService;
  /** Onboarding 完成记录（本地持久化）；旧测试 double / 不支持的 host 可不提供。 */
  readonly onboardingRecordService?: IOnboardingRecordService;
  readonly credentialService: ICredentialService;
  readonly broadcastService: IBroadcastService;
  readonly lcodeTaskService: ILCodeTaskService;
  /** 窗口 Host 聚合面；旧 server wire 或测试 double 可暂不提供。 */
  readonly windowControllerService?: IWindowControllerService;
  readonly windowWorkspaceService?: IWindowWorkspaceService;
  /** 客户端本地 factory；服务代理复用当前 RPC 连接，绝不创建远端连接。 */
  createWorkspaceServiceAccessor?(scope: WindowWorkspaceScope): IServiceAccessor;
  readonly lcodeAgentService: ILCodeAgentService;
  readonly lcodeSessionService: ILCodeSessionService;
  // CUA 是 opt-in 内测特性：local macOS host 提供，远端 等 host 没有。可选避免连锁必填。
  readonly cuaPermissionService?: ICuaPermissionService;
  readonly conversationShareService: IConversationShareService;
  readonly fileWatcherService: IFileWatcherService;
  readonly oauthService: IOAuthService;
  /** 当前 Environment 的 Provider 配置与设置视图。 */
  readonly providerSettingsService: IProviderSettingsService;
  /** 当前 Environment 的模型授权账号；旧 Host 缺能力时不可回落本机。 */
  readonly providerAccountService?: IProviderAccountService;
  /** 当前 Environment Registry 发布的唯一模型选择 View。 */
  readonly modelSelectionService: IModelSelectionService;
  readonly usageStatsService: IUsageStatsService;
  readonly applicationConfigService: IApplicationConfigService;
  readonly clientConfigService: IClientConfigService;
  readonly clientScenesService: IClientScenesService;
  readonly skillsService: ISkillsService;
  readonly skillSyncService: ISkillSyncService;
  readonly mcpSyncService: IMcpSyncService;
  readonly pluginSyncService: IPluginSyncService;
  readonly pluginsService: IPluginsService;
  /** 设置页插件管理（UI 不再直触 lcodeAgentService 的 plugins/* 面） */
  readonly pluginManagementService: IPluginManagementService;
  readonly subagentsService: ISubagentsService;
  readonly commandsService: ICommandsService;
  readonly hooksService: IHooksService;
  readonly memoryService: IMemoryService;
  readonly settingsSyncService: ISettingsSyncService;
  readonly feedbackService: IFeedbackService;
  readonly promptAttachmentTransferService: IPromptAttachmentTransferService;
}
