import {
  ICommandsService,
  IFileService,
  IGitBackupService,
  IGitManagementService,
  IGitService,
  IHooksService,
  ILCodeAgentService,
  IMcpSyncService,
  IPluginManagementService,
  IPluginsService,
  IPluginSyncService,
  IProjectExecutionSetService,
  IRuntimeEnvironmentService,
  ISettingsSyncService,
  ISkillsService,
  ISkillSyncService,
  ISubagentsService,
  ISystemService,
  ITerminalService,
  IWorktreeService,
  ServiceCollection,
} from "@lcode/services";
import type { RemoteConnection } from "./remote/index.js";

/**
 * 组装 `/ws/remote/:id` 远端桥接的 ServiceCollection。
 * 修复依据：Web 远端桥接此前漏注册 Agent 能力相关服务，导致设置页在 Web 远端模式下
 * 无法访问远端的插件、技能、命令、钩子、MCP 与外部导入服务；按远端实际暴露透传，不回退本机。
 */
export function buildRemoteBridgeServiceCollection(
  services: RemoteConnection["services"],
): ServiceCollection {
  const remoteServices = new ServiceCollection()
    .register(IFileService, services.fileService)
    .register(IGitService, services.gitService)
    .register(IWorktreeService, services.worktreeService)
    .register(ISystemService, services.systemService)
    .register(ITerminalService, services.terminalService);

  if (services.projectExecutionSetService) {
    remoteServices.register(IProjectExecutionSetService, services.projectExecutionSetService);
  }
  if (services.runtimeEnvironmentService) {
    remoteServices.register(IRuntimeEnvironmentService, services.runtimeEnvironmentService);
  }
  if (services.gitBackupService) {
    remoteServices.register(IGitBackupService, services.gitBackupService);
  }
  if (services.gitManagementService) {
    remoteServices.register(IGitManagementService, services.gitManagementService);
  }
  if (services.lcodeAgentService) {
    remoteServices.register(ILCodeAgentService, services.lcodeAgentService);
  }
  if (services.skillsService) {
    remoteServices.register(ISkillsService, services.skillsService);
  }
  if (services.skillSyncService) {
    remoteServices.register(ISkillSyncService, services.skillSyncService);
  }
  if (services.mcpSyncService) {
    remoteServices.register(IMcpSyncService, services.mcpSyncService);
  }
  if (services.pluginSyncService) {
    remoteServices.register(IPluginSyncService, services.pluginSyncService);
  }
  if (services.pluginsService) {
    remoteServices.register(IPluginsService, services.pluginsService);
  }
  if (services.pluginManagementService) {
    remoteServices.register(IPluginManagementService, services.pluginManagementService);
  }
  if (services.commandsService) {
    remoteServices.register(ICommandsService, services.commandsService);
  }
  if (services.subagentsService) {
    remoteServices.register(ISubagentsService, services.subagentsService);
  }
  if (services.hooksService) {
    remoteServices.register(IHooksService, services.hooksService);
  }
  if (services.settingsSyncService) {
    remoteServices.register(ISettingsSyncService, services.settingsSyncService);
  }
  return remoteServices;
}
