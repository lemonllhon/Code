import type {
  ICommandsService,
  IMcpSyncService,
  ISkillsService,
  ILCodeAgentService,
  ILCodeSessionService,
} from "@lcode/services";
import { logger } from "@/shared/lib/logger.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/features/settings/plugins-mcp/model/lcodeDraftSkillInvalidation.js";
import { refreshSharedSkillStoreForWorkspace } from "@/features/settings/plugins-mcp/model/skillStoreRefresh.js";
import { mergeSlashCommandsAfterCommandRefresh } from "@/features/settings/plugins-mcp/pluginSlashCommandRefresh.js";
import { useCommandsStore } from "@/features/settings/plugins-mcp/store/commandsStore.js";
import { useMcpStore } from "@/features/settings/plugins-mcp/store/mcpStore.js";
import { usePluginManagementStore } from "@/features/settings/plugins-mcp/store/pluginManagementStore.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function refreshSlashCommandsForWorkspace(params: {
  commandsService: ICommandsService;
  reason: string;
  workspacePath: string;
  workspaceIdentity?: string | null;
}): Promise<void> {
  const { commandsService, reason, workspacePath } = params;
  const workspaceIdentity = params.workspaceIdentity?.trim() || null;
  const workspaceIdentityParam = workspaceIdentity ?? undefined;

  try {
    const result = await commandsService.list({
      workspacePath,
      ...(workspaceIdentityParam ? { workspaceIdentity: workspaceIdentityParam } : {}),
    });

    const commandsStore = useCommandsStore.getState();
    if (
      commandsStore.workspacePath === workspacePath &&
      commandsStore.workspaceIdentity === workspaceIdentity
    ) {
      useCommandsStore.setState({
        commands: result.commands,
        userCommands: result.userCommands,
        pluginCommands: result.pluginCommands,
        capability: result.capability,
        loadedWorkspacePath: workspacePath,
        loadedWorkspaceIdentity: workspaceIdentity,
        loading: false,
        error: null,
      });
    }

    const lcodeSessionStore = useLCodeSessionStore.getState();
    const currentSlashCommands = lcodeSessionStore.getWorkspaceState(
      workspacePath,
      workspaceIdentityParam,
    ).slashCommands;
    // 远程插件同步入口不一定打开过命令设置页，commandsStore 可能尚未初始化。
    // 输入框 `/` 面板读取的是 lcodeSessionStore.slashCommands，所以同步后必须直接
    // 向当前远端 workspace 拉取 commands 并写回 slashCommands，不能只刷新设置页 store。
    lcodeSessionStore.setSlashCommands(
      workspacePath,
      mergeSlashCommandsAfterCommandRefresh(currentSlashCommands, result.commands),
      workspaceIdentityParam,
    );
  } catch (error) {
    const commandsStore = useCommandsStore.getState();
    if (
      commandsStore.workspacePath === workspacePath &&
      commandsStore.workspaceIdentity === workspaceIdentity
    ) {
      useCommandsStore.setState({
        loading: false,
        error: toMessage(error),
      });
    }
    logger.warn("[plugins] refresh slash commands after remote plugin sync failed", {
      reason,
      workspaceIdentity,
      workspacePath,
      error: toMessage(error),
    });
  }
}

/** 插件启停/安装/卸载/更新后统一收尾：失效草稿并刷新技能与斜杠命令。 */
export async function syncWorkspaceCapabilitiesAfterPluginChange(params: {
  commandsService?: ICommandsService;
  lcodeSessionService: Pick<ILCodeSessionService, "closeSession">;
  reason: string;
  skillsService?: ISkillsService;
  workspaceIdentity?: string | null;
  workspacePath?: string | null;
}): Promise<void> {
  const workspacePath = params.workspacePath;
  if (!workspacePath) return;
  const workspaceIdentity = params.workspaceIdentity?.trim() || null;
  await invalidateDeferredDraftSessionForSkillChange({
    lcodeSessionService: params.lcodeSessionService,
    workspacePath,
    workspaceIdentity: workspaceIdentity ?? undefined,
    reason: params.reason,
  });
  if (params.skillsService) {
    await refreshSharedSkillStoreForWorkspace({
      workspacePath,
      workspaceIdentity,
      skillsService: params.skillsService,
    });
  }
  if (params.commandsService) {
    await refreshSlashCommandsForWorkspace({
      commandsService: params.commandsService,
      reason: params.reason,
      workspacePath,
      workspaceIdentity,
    });
  }
}

export async function refreshWorkspacePluginCapabilitiesAfterRemoteSync(params: {
  commandsService: ICommandsService;
  mcpSyncService: IMcpSyncService;
  reason: string;
  skillsService: ISkillsService;
  workspaceIdentity?: string | null;
  workspacePath?: string | null;
  lcodeAgentService: ILCodeAgentService;
  lcodeSessionService: Pick<ILCodeSessionService, "closeSession">;
}): Promise<void> {
  const workspacePath = params.workspacePath;
  if (!workspacePath) {
    return;
  }
  const workspaceIdentity = params.workspaceIdentity?.trim() || null;
  const workspaceIdentityParam = workspaceIdentity ?? undefined;
  const pluginStore = usePluginManagementStore.getState();

  if (
    pluginStore.workspacePath === workspacePath &&
    pluginStore.workspaceIdentity === workspaceIdentity
  ) {
    await pluginStore.refresh(params.lcodeAgentService);
  }

  await invalidateDeferredDraftSessionForSkillChange({
    lcodeSessionService: params.lcodeSessionService,
    workspacePath,
    workspaceIdentity: workspaceIdentityParam,
    reason: params.reason,
  });
  await refreshSharedSkillStoreForWorkspace({
    workspacePath,
    workspaceIdentity: workspaceIdentityParam,
    skillsService: params.skillsService,
  });
  await refreshSlashCommandsForWorkspace({
    commandsService: params.commandsService,
    reason: params.reason,
    workspacePath,
    workspaceIdentity,
  });
  await useMcpStore
    .getState()
    .ensureLoadedForWorkspace(workspacePath, params.mcpSyncService, workspaceIdentityParam);
}
