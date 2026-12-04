import type { ICommandsService, ILCodeSessionService } from "@lcode/services";
import type { LCodeAvailablePluginSummary, PluginCommand } from "@lcode/shared";
import { canonicalizeLCodePluginId } from "@lcode/shared";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/lcodeDraftSkillInvalidation.js";
import { refreshSlashCommandsForWorkspace } from "@/lib/remotePluginSyncRefresh.js";

export function buildCanonicalPluginListingMap(
  availablePlugins: readonly LCodeAvailablePluginSummary[],
): Map<string, LCodeAvailablePluginSummary["listing"]> {
  return new Map(
    availablePlugins.map((plugin) => [canonicalizeLCodePluginId(plugin.id), plugin.listing]),
  );
}

export function getCanonicalPluginCommandId(
  command: Pick<PluginCommand, "pluginName" | "pluginMarketplace">,
): string {
  return canonicalizeLCodePluginId(
    `${command.pluginName.trim()}@${command.pluginMarketplace.trim()}`,
  );
}

export function groupPluginCommandsCanonically(
  commands: readonly PluginCommand[],
): Array<[string, PluginCommand[]]> {
  const groups = new Map<string, PluginCommand[]>();
  for (const command of commands) {
    const key = getCanonicalPluginCommandId(command);
    groups.set(key, [...(groups.get(key) ?? []), command]);
  }
  return Array.from(groups.entries()).sort(([left], [right]) => left.localeCompare(right));
}

/** 命令增删改启停/导入后同步刷新 Composer `/` 面板与失效待激活草稿会话。 */
export async function syncSlashCommandsAfterCommandMutation(params: {
  commandsService: ICommandsService;
  lcodeSessionService: Pick<ILCodeSessionService, "closeSession">;
  reason: string;
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}): Promise<void> {
  if (!params.workspacePath) return;
  await invalidateDeferredDraftSessionForSkillChange({
    lcodeSessionService: params.lcodeSessionService,
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity ?? undefined,
    reason: params.reason,
  });
  await refreshSlashCommandsForWorkspace({
    commandsService: params.commandsService,
    reason: params.reason,
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
  });
}
